package local.grigdesk.client;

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
}
