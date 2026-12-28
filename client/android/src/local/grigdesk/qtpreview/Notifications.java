package local.grigdesk.qtpreview;

import android.Manifest;
import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;

public final class Notifications {
    private Notifications() {}

    // Запрос возникает из явного действия в настройках. Отсутствие права
    // при фоновом событии не открывает диалог поверх других приложений.
    public static void request(Context context) {
        if (Build.VERSION.SDK_INT < 33 || !(context instanceof Activity)) {
            return;
        }

        Activity activity = (Activity) context;
        activity.runOnUiThread(() -> {
            String permission = Manifest.permission.POST_NOTIFICATIONS;
            if (activity.checkSelfPermission(permission) != PackageManager.PERMISSION_GRANTED) {
                activity.requestPermissions(new String[]{permission}, 2101);
            }
        });
    }

    /**
     * Два канала позволяют системе сохранить выбор звука для каждого.
     * Переход открывает клиент без идентификатора чата и содержимого сообщений.
     */
    public static boolean show(Context context, String message, boolean sound) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager == null || !manager.areNotificationsEnabled()) {
            return false;
        }

        String id = sound ? "events" : "silent";
        int importance = sound ? NotificationManager.IMPORTANCE_DEFAULT : NotificationManager.IMPORTANCE_LOW;
        CharSequence name = context.getApplicationInfo().loadLabel(context.getPackageManager());
        NotificationChannel channel = new NotificationChannel(id, name, importance);
        if (!sound) {
            channel.setSound(null, null);
        }
        manager.createNotificationChannel(channel);
        if (manager.getNotificationChannel(id).getImportance() == NotificationManager.IMPORTANCE_NONE) {
            return false;
        }

        Intent intent = context.getPackageManager().getLaunchIntentForPackage(context.getPackageName());
        if (intent == null) {
            return false;
        }
        intent.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent open = PendingIntent.getActivity(context, 0, intent, PendingIntent.FLAG_IMMUTABLE);
        Notification notification = new Notification.Builder(context, id)
            .setSmallIcon(context.getApplicationInfo().icon)
            .setContentTitle(name)
            .setContentText(message)
            .setContentIntent(open)
            .setAutoCancel(true)
            .build();

        try {
            manager.notify(message.hashCode(), notification);
            return true;
        } catch (SecurityException denied) {
            return false;
        }
    }
}
