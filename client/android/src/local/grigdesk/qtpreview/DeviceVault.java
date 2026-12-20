package local.grigdesk.qtpreview;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import java.nio.charset.StandardCharsets;
import java.security.KeyStore;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

public final class DeviceVault {
    private static final String ALIAS = "grigdesk.qt.device";

    private DeviceVault() {
    }

    /**
     * Ключ шифрования не покидает системное хранилище. При утрате ключа
     * старый сертификат не заменяем автоматически новым при открытии профиля.
     */
    public static synchronized String access(Context context, String input) {
        try {
            SharedPreferences prefs = context.getSharedPreferences(ALIAS, Context.MODE_PRIVATE);
            KeyStore vault = KeyStore.getInstance("AndroidKeyStore");
            vault.load(null);
            SecretKey key = (SecretKey) vault.getKey(ALIAS, null);
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");

            if (input.isEmpty()) {
                if (!prefs.contains("data")) {
                    return "";
                }
                byte[] nonce = Base64.decode(prefs.getString("nonce", ""), Base64.NO_WRAP);
                byte[] data = Base64.decode(prefs.getString("data", ""), Base64.NO_WRAP);
                cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, nonce));
                return new String(cipher.doFinal(data), StandardCharsets.UTF_8);
            }

            if (key == null) {
                KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES,
                    "AndroidKeyStore");
                int usage = KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT;
                generator.init(new KeyGenParameterSpec.Builder(ALIAS, usage)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .build());
                key = generator.generateKey();
            }
            cipher.init(Cipher.ENCRYPT_MODE, key);
            byte[] data = cipher.doFinal(input.getBytes(StandardCharsets.UTF_8));
            boolean saved = prefs.edit()
                .putString("nonce", Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP))
                .putString("data", Base64.encodeToString(data, Base64.NO_WRAP))
                .commit();
            return saved ? input : null;
        } catch (Exception unavailable) {
            return null;
        }
    }
}
