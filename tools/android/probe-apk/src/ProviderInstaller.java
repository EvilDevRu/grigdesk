package local.grigdesk.client;

import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.net.LocalServerSocket;
import android.net.LocalSocket;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.Process;
import android.provider.Settings;
import android.util.Log;

import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.security.MessageDigest;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

/**
 * Мост локального сервера к PackageInstaller. Запрос от собственного UID содержит
 * имя известного модуля и хеш. Пути, Intent и команды извне не принимаются.
 */
public final class ProviderInstaller implements AutoCloseable {
    private static final String TAG = "GrigDeskInstaller";
    private static final int SETTINGS_REQUEST = 4839;
    private static final int TIMEOUT_SECONDS = 150;
    private static final Handler ui = new Handler(Looper.getMainLooper());
    private static final AtomicReference<Operation> current = new AtomicReference<>();
    private static ProbeLauncherActivity visible;

    private final LocalServerService service;
    private final LocalServerSocket socket;
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    final String name = "grigdesk-" + UUID.randomUUID();

    ProviderInstaller(LocalServerService service) throws IOException {
        this.service = service;
        socket = new LocalServerSocket(name);
        worker.execute(this::serve);
    }

    /**
     * Один сервер обслуживает одну операцию. Сбой отдельного клиента не должен
     * закрывать сокет или снимать возможность следующей попытки из карточки.
     */
    private void serve() {
        while (!worker.isShutdown()) {
            try (LocalSocket client = socket.accept()) {
                if (client.getPeerCredentials().getUid() != Process.myUid()) {
                    continue;
                }

                client.setSoTimeout(5_000);
                String command = readCommand(client.getInputStream());
                String status = execute(command);

                client.getOutputStream().write((status + "\n").getBytes(StandardCharsets.US_ASCII));
            } catch (Throwable error) {
                // Сбой одной команды, включая Error (нехватка памяти на байтах пакета,
                // отсутствующий класс), не должен закрывать сокет: иначе Node ждёт
                // ответа до таймаута.
                if (!worker.isShutdown()) {
                    Log.w(TAG, "Запрос установщику прерван");
                }
            }
        }
    }

    /**
     * Считываем ровно одну короткую строку. Ограничение действует до выделения
     * памяти под команду, в том числе если отправитель не завершил строку.
     */
    private static String readCommand(InputStream source) throws IOException {
        StringBuilder text = new StringBuilder();

        while (text.length() < 128) {
            int value = source.read();

            if (value == '\n') {
                return text.toString();
            }
            if (value < 32 || value > 126) {
                break;
            }
            text.append((char) value);
        }

        return "";
    }

    /**
     * После системного результата заново читаем PackageManager и обновляем
     * команды до ответа Node. Клиент проверяет уже конечный исполняемый файл.
     */
    private String execute(String command) {
        boolean removing = command.matches("remove (dsh|codex)");

        if (!removing && !command.matches("install (dsh|codex) [0-9]{1,3}(\\.[0-9]{1,3}){2} [a-f0-9]{64}")) {
            return "invalid";
        }

        String[] parts = command.split(" ");
        String suffix = parts[1];
        Operation operation = new Operation();

        if (!current.compareAndSet(null, operation)) {
            operation.callback.cancel();

            return "busy";
        }

        try {
            String result = removing ? remove(operation, suffix)
                : install(operation, suffix, parts[2], parts[3]);

            if (result.equals("ok")) {
                service.refreshProviderCommands();
            }

            return result;
        } catch (Exception error) {
            Log.w(TAG, "Операция не завершена: " + error.getClass().getSimpleName());

            return "failed";
        } finally {
            current.compareAndSet(operation, null);
            operation.callback.cancel();
        }
    }

    /**
     * Сверяем подпись и версию до обращения за разрешением. Затем считаем
     * контрольную сумму именно тех байтов, которые записаны в сессию Android.
     */
    private String install(Operation operation, String suffix, String version, String expected)
            throws Exception {
        File directory = new File(service.getFilesDir(), "provider-apks");
        File apk = new File(directory, expected + ".apk");
        PackageManager manager = service.getPackageManager();

        if (!Files.isDirectory(directory.toPath(), LinkOption.NOFOLLOW_LINKS)
            || !Files.isRegularFile(apk.toPath(), LinkOption.NOFOLLOW_LINKS)
            || apk.length() <= 0 || apk.length() > 512L * 1024 * 1024) {
            return "invalid";
        }

        PackageInfo archive = manager.getPackageArchiveInfo(
            apk.getAbsolutePath(), PackageManager.GET_SIGNING_CERTIFICATES);

        if (!service.matchesProvider(archive, suffix) || !version.equals(archive.versionName)) {
            return "signature";
        }
        if (!manager.canRequestPackageInstalls()) {
            Intent settings = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:" + service.getPackageName()));

            operation.show(settings, true);
            if (!operation.permission.get(TIMEOUT_SECONDS, TimeUnit.SECONDS)) {
                return "cancelled";
            }
        }

        PackageInstaller installer = manager.getPackageInstaller();
        PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(
            PackageInstaller.SessionParams.MODE_FULL_INSTALL);

        params.setAppPackageName(archive.packageName);
        params.setSize(apk.length());
        if (Build.VERSION.SDK_INT >= 31) {
            params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_REQUIRED);
        }

        int sessionId = installer.createSession(params);
        boolean finished = false;

        try (PackageInstaller.Session session = installer.openSession(sessionId)) {
            if (!copyArchive(session, apk, expected)) {
                return "signature";
            }

            session.commit(operation.callback.getIntentSender());

            String result = operation.outcome.get(TIMEOUT_SECONDS, TimeUnit.SECONDS);

            finished = true;

            return result;
        } finally {
            if (!finished) {
                try {
                    installer.abandonSession(sessionId);
                } catch (SecurityException ignored) {
                    // Android уже закрыл сессию.
                }
            }
        }
    }

    /**
     * Файл читается порциями вне потока интерфейса. В приложение попадает
     * только проверенный APK, который пользователь подтвердит в окне Android.
     */
    private static boolean copyArchive(PackageInstaller.Session session, File apk, String expected)
            throws Exception {
        MessageDigest hash = MessageDigest.getInstance("SHA-256");

        try (InputStream input = Files.newInputStream(apk.toPath(), LinkOption.NOFOLLOW_LINKS);
             OutputStream output = session.openWrite("base.apk", 0, apk.length())) {
            byte[] buffer = new byte[128 * 1024];
            int count;

            while ((count = input.read(buffer)) != -1) {
                hash.update(buffer, 0, count);
                output.write(buffer, 0, count);
            }
            session.fsync(output);
        }

        StringBuilder hex = new StringBuilder();

        for (byte value : hash.digest()) {
            hex.append(Character.forDigit((value & 255) >> 4, 16));
            hex.append(Character.forDigit(value & 15, 16));
        }

        return expected.contentEquals(hex);
    }

    /**
     * Удалять разрешено только совпадающий по имени и подписи модуль.
     * Профили доступа и данные основной программы находятся в другом пакете.
     */
    private String remove(Operation operation, String suffix) throws Exception {
        PackageManager manager = service.getPackageManager();
        PackageInfo pack = manager.getPackageInfo(
            service.getPackageName() + "." + suffix, PackageManager.GET_SIGNING_CERTIFICATES);

        if (!service.matchesProvider(pack, suffix)) {
            return "signature";
        }

        manager.getPackageInstaller().uninstall(pack.packageName, operation.callback.getIntentSender());

        return operation.outcome.get(TIMEOUT_SECONDS, TimeUnit.SECONDS);
    }

    /**
     * Системные окна открывает только текущая видимая Activity. Пока пользователь
     * в другом приложении, запрос ограниченное время ждёт возврата в GrigDesk.
     */
    static void resume(ProbeLauncherActivity activity) {
        visible = activity;
        Operation operation = current.get();

        if (operation != null) {
            operation.present();
        }
    }

    static void pause(ProbeLauncherActivity activity) {
        if (visible == activity) {
            visible = null;
        }
    }

    /**
     * Возврат из настроек не означает согласия. Перед созданием сессии проверяем
     * фактически выданное разрешение именно у приложения с локальным сервером.
     */
    static boolean handlePermission(ProbeLauncherActivity activity, int code) {
        if (code != SETTINGS_REQUEST) {
            return false;
        }

        Operation operation = current.get();

        if (operation != null) {
            operation.permission.complete(activity.getPackageManager().canRequestPackageInstalls());
        }

        return true;
    }

    private final class Operation {
        final String action = "local.grigdesk.provider." + UUID.randomUUID();
        final CompletableFuture<Boolean> permission = new CompletableFuture<>();
        final CompletableFuture<String> outcome = new CompletableFuture<>();
        final PendingIntent callback = PendingIntent.getBroadcast(service, 0,
            new Intent(service, Result.class).setAction(action),
            Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);

        private Intent next;
        private boolean settings;

        void show(Intent intent, boolean requestPermission) {
            ui.post(() -> {
                next = intent;
                settings = requestPermission;
                present();
            });
        }

        /**
         * События onResume и получения Intent могут идти в любом порядке.
         * Забираем Intent один раз и отбрасываем ответ от истёкшей операции.
         */
        void present() {
            if (next == null || visible == null || current.get() != this || outcome.isDone()) {
                return;
            }

            Intent intent = next;

            next = null;
            try {
                if (settings) {
                    visible.startActivityForResult(intent, SETTINGS_REQUEST);
                } else {
                    visible.startActivity(intent);
                }
            } catch (RuntimeException error) {
                permission.complete(false);
                outcome.complete("failed");
            }
        }
    }

    /**
     * Закрытый receiver связан со случайным action одной сессии. Промежуточный
     * запрос согласия пользователя не считается успешным завершением операции.
     */
    public static final class Result extends BroadcastReceiver {
        @Override
        public void onReceive(Context context, Intent intent) {
            Operation operation = current.get();

            if (operation == null || !operation.action.equals(intent.getAction())) {
                return;
            }

            int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);

            if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
                Intent confirmation = Build.VERSION.SDK_INT >= 33
                    ? intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent.class)
                    : intent.getParcelableExtra(Intent.EXTRA_INTENT);

                if (confirmation != null) {
                    operation.show(confirmation, false);

                    return;
                }
            }

            operation.outcome.complete(status == PackageInstaller.STATUS_SUCCESS ? "ok"
                : status == PackageInstaller.STATUS_FAILURE_ABORTED ? "cancelled" : "failed");
        }
    }

    @Override
    public void close() {
        worker.shutdownNow();
        try {
            socket.close();
        } catch (IOException ignored) {
            // Служба завершается.
        }
    }
}
