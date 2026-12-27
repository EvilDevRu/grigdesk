package local.grigdesk.qtpreview;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.view.WindowManager;

import com.google.zxing.client.android.Intents;
import com.journeyapps.barcodescanner.CaptureActivity;
import com.journeyapps.barcodescanner.ScanOptions;

public final class PairScanner extends CaptureActivity {
    /**
     * Отдельный экран сам запрашивает камеру и освобождает её при уходе.
     * Отказ возвращаем в форму Qt, где остаётся доступной вставка строки.
     */
    public static Intent intent(Context context, String prompt) {
        if (!context.getPackageManager().hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY)) {
            return null;
        }

        return new ScanOptions()
            .setCaptureActivity(PairScanner.class)
            .setDesiredBarcodeFormats(ScanOptions.QR_CODE)
            .setOrientationLocked(false)
            .setBarcodeImageEnabled(false)
            .setBeepEnabled(false)
            .setPrompt(prompt)
            .addExtra(Intents.Scan.SHOW_MISSING_CAMERA_PERMISSION_DIALOG, false)
            .createScanIntent(context);
    }

    @Override
    protected void onCreate(Bundle state) {
        // Одноразовый код в видоискателе не должен попадать в обзор задач Android.
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        super.onCreate(state);
    }
}
