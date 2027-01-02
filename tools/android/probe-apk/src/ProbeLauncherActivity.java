package local.grigdesk.client;

import android.content.Intent;
import org.qtproject.qt.android.bindings.QtActivity;

/**
 * Окно и заставка принадлежат обычному Qt-клиенту. Видимая Activity запускает
 * только локальную службу, в том числе при возвращении после её остановки.
 */
public final class ProbeLauncherActivity extends QtActivity {
    @Override
    public void onStart() {
        super.onStart();
        LocalServerService.launch(this);
    }

    @Override
    public void onResume() {
        super.onResume();
        ProviderInstaller.resume(this);
    }

    @Override
    public void onPause() {
        ProviderInstaller.pause(this);
        super.onPause();
    }

    @Override
    public void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (!ProviderInstaller.handlePermission(this, requestCode)) {
            super.onActivityResult(requestCode, resultCode, data);
        }
    }
}
