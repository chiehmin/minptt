package dev.cmwang.minptt;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyPermanentlyInvalidatedException;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.InvalidAlgorithmParameterException;
import java.security.InvalidKeyException;
import java.security.KeyStore;
import java.security.UnrecoverableKeyException;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import javax.crypto.AEADBadTagException;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

final class PttNativeCredentialVault {

    private final PttNativePlugin plugin;

    PttNativeCredentialVault(@NonNull PttNativePlugin plugin) {
        this.plugin = plugin;
    }

    private static final int MAX_SAVED_ACCOUNTS = 20;
    private static final String KEYSTORE_PROVIDER = "AndroidKeyStore";
    private static final String KEY_ALIAS = "minptt_ptt_cred_v1";
    private static final String PREFS_NAME = "minptt_secure_vault";
    private static final String PREF_IV = "cred_iv";
    private static final String PREF_DATA = "cred_data";

    private static final class VaultAccount {
        final String username;
        final String password;
        final long updatedAt;

        VaultAccount(String username, String password, long updatedAt) {
            this.username = username;
            this.password = password;
            this.updatedAt = updatedAt;
        }
    }

    private static final class CredentialVault {
        @Nullable
        String activeUsername;
        final List<VaultAccount> accounts;

        CredentialVault(@Nullable String activeUsername, List<VaultAccount> accounts) {
            this.activeUsername = activeUsername;
            this.accounts = accounts;
        }
    }

    private final Object vaultLock = new Object();

    private void deleteSecretKeyLocked() {
        try {
            KeyStore ks = KeyStore.getInstance(KEYSTORE_PROVIDER);
            ks.load(null);
            if (ks.containsAlias(KEY_ALIAS)) {
                ks.deleteEntry(KEY_ALIAS);
            }
        } catch (Exception ignored) {
            // Best-effort cleanup so an invalidated or corrupted key alias can be recreated
        }
    }

    private SecretKey getOrCreateSecretKey() throws Exception {
        KeyStore ks = KeyStore.getInstance(KEYSTORE_PROVIDER);
        ks.load(null);
        if (ks.containsAlias(KEY_ALIAS)) {
            KeyStore.Entry entry = ks.getEntry(KEY_ALIAS, null);
            if (entry instanceof KeyStore.SecretKeyEntry) {
                return ((KeyStore.SecretKeyEntry) entry).getSecretKey();
            }
            ks.deleteEntry(KEY_ALIAS);
        }
        KeyGenerator keyGen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE_PROVIDER);
        KeyGenParameterSpec spec = new KeyGenParameterSpec.Builder(
            KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build();
        keyGen.init(spec);
        return keyGen.generateKey();
    }

    private SharedPreferences getVaultPrefs() {
        return plugin.getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    private void deleteVaultLocked() throws IOException {
        boolean committed = getVaultPrefs().edit().remove(PREF_IV).remove(PREF_DATA).commit();
        if (!committed) {
            throw new IOException("Failed to clear credential vault preferences");
        }
    }

    private CredentialVault readCredentialVaultLocked() throws Exception {
        SharedPreferences prefs = getVaultPrefs();
        String ivB64 = prefs.getString(PREF_IV, null);
        String dataB64 = prefs.getString(PREF_DATA, null);
        if (ivB64 == null || dataB64 == null) {
            return new CredentialVault(null, new ArrayList<>());
        }

        try {
            SecretKey key = getOrCreateSecretKey();
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            byte[] iv = Base64.decode(ivB64, Base64.NO_WRAP);
            byte[] encrypted = Base64.decode(dataB64, Base64.NO_WRAP);
            // AES-GCM with a 128-bit auth tag requires at least 16 bytes of ciphertext.
            // Reject truncated payloads explicitly instead of wiping on IllegalBlockSizeException,
            // which AOSP AndroidKeyStore can throw as a wrapper around transient KeyStore errors.
            if (encrypted.length < 16) {
                throw new IllegalArgumentException("Truncated AES-GCM credential payload");
            }
            cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, iv));
            String jsonStr = new String(cipher.doFinal(encrypted), StandardCharsets.UTF_8);
            JSONObject payload = new JSONObject(jsonStr);

            // v2 multi-account vault format
            JSONArray rawAccounts = payload.optJSONArray("accounts");
            if (rawAccounts != null) {
                List<VaultAccount> accounts = new ArrayList<>();
                Set<String> seenLower = new HashSet<>();
                for (int i = 0; i < rawAccounts.length(); i++) {
                    JSONObject item = rawAccounts.optJSONObject(i);
                    if (item == null) continue;
                    String user = item.optString("username", "").trim();
                    String pass = item.optString("password", "");
                    if (user.isEmpty() || pass.isEmpty()) continue;
                    String lower = user.toLowerCase(Locale.ROOT);
                    if (seenLower.contains(lower)) continue;
                    seenLower.add(lower);
                    long updatedAt = item.optLong("updatedAt", 0L);
                    accounts.add(new VaultAccount(user, pass, updatedAt));
                    if (accounts.size() >= MAX_SAVED_ACCOUNTS) break;
                }
                String activeUsername = null;
                if (!payload.isNull("activeUsername")) {
                    String rawActive = payload.optString("activeUsername", "").trim();
                    if (!rawActive.isEmpty()) {
                        String lowerActive = rawActive.toLowerCase(Locale.ROOT);
                        for (VaultAccount acc : accounts) {
                            if (acc.username.toLowerCase(Locale.ROOT).equals(lowerActive)) {
                                activeUsername = acc.username;
                                break;
                            }
                        }
                    }
                }
                return new CredentialVault(activeUsername, accounts);
            }

            // Automatic v1 single-account migration
            String v1User = payload.optString("username", "").trim();
            String v1Pass = payload.optString("password", "");
            if (!v1User.isEmpty() && !v1Pass.isEmpty()) {
                List<VaultAccount> migrated = new ArrayList<>();
                migrated.add(new VaultAccount(v1User, v1Pass, 0L));
                return new CredentialVault(v1User, migrated);
            }

            throw new JSONException("Invalid credential vault format");
        } catch (KeyPermanentlyInvalidatedException ex) {
            // Key permanently invalidated by OS security state change: delete alias & wipe vault cleanly
            deleteSecretKeyLocked();
            deleteVaultLocked();
            return new CredentialVault(null, new ArrayList<>());
        } catch (InvalidKeyException | UnrecoverableKeyException ex) {
            // Key corrupted or unrecoverable: delete alias & wipe vault cleanly so future saves recreate it
            deleteSecretKeyLocked();
            deleteVaultLocked();
            return new CredentialVault(null, new ArrayList<>());
        } catch (AEADBadTagException | InvalidAlgorithmParameterException | JSONException | IllegalArgumentException ex) {
            // Ciphertext tampered or payload permanently corrupted: wipe vault cleanly
            deleteVaultLocked();
            return new CredentialVault(null, new ArrayList<>());
        }
    }

    private void writeCredentialVaultLocked(@NonNull CredentialVault vault) throws Exception {
        if (vault.accounts.isEmpty()) {
            deleteVaultLocked();
            return;
        }
        JSONArray accountsArr = new JSONArray();
        int count = Math.min(vault.accounts.size(), MAX_SAVED_ACCOUNTS);
        for (int i = 0; i < count; i++) {
            VaultAccount entry = vault.accounts.get(i);
            JSONObject obj = new JSONObject();
            obj.put("username", entry.username);
            obj.put("password", entry.password);
            obj.put("updatedAt", entry.updatedAt);
            accountsArr.put(obj);
        }

        JSONObject payload = new JSONObject();
        payload.put("version", 2);
        payload.put("activeUsername", vault.activeUsername != null ? vault.activeUsername : JSONObject.NULL);
        payload.put("accounts", accountsArr);

        byte[] plaintext = payload.toString().getBytes(StandardCharsets.UTF_8);
        byte[] iv;
        byte[] encrypted;
        for (int attempt = 0; ; attempt++) {
            try {
                SecretKey key = getOrCreateSecretKey();
                Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
                cipher.init(Cipher.ENCRYPT_MODE, key);
                iv = cipher.getIV();
                encrypted = cipher.doFinal(plaintext);
                break;
            } catch (KeyPermanentlyInvalidatedException ex) {
                if (attempt > 0) throw ex;
                deleteSecretKeyLocked();
            } catch (InvalidKeyException | UnrecoverableKeyException ex) {
                if (attempt > 0) throw ex;
                deleteSecretKeyLocked();
            }
        }

        boolean committed = getVaultPrefs()
            .edit()
            .putString(PREF_IV, Base64.encodeToString(iv, Base64.NO_WRAP))
            .putString(PREF_DATA, Base64.encodeToString(encrypted, Base64.NO_WRAP))
            .commit();
        if (!committed) {
            throw new IOException("Failed to persist credential vault preferences");
        }
    }

    public void saveCredentials(PluginCall call) {
        String rawUsername = call.getString("username");
        String password = call.getString("password");
        if (rawUsername == null || rawUsername.trim().isEmpty() || password == null || password.isEmpty()) {
            call.reject("Missing username or password", "INVALID_ARGUMENT");
            return;
        }
        String username = rawUsername.trim();
        synchronized (vaultLock) {
            try {
                CredentialVault vault = readCredentialVaultLocked();
                String lower = username.toLowerCase(Locale.ROOT);
                for (int i = vault.accounts.size() - 1; i >= 0; i--) {
                    if (vault.accounts.get(i).username.toLowerCase(Locale.ROOT).equals(lower)) {
                        vault.accounts.remove(i);
                    }
                }
                vault.accounts.add(0, new VaultAccount(username, password, System.currentTimeMillis()));
                while (vault.accounts.size() > MAX_SAVED_ACCOUNTS) {
                    vault.accounts.remove(vault.accounts.size() - 1);
                }
                vault.activeUsername = username;
                writeCredentialVaultLocked(vault);
                call.resolve();
            } catch (Exception ex) {
                call.reject("無法安全儲存憑證: " + ex.getMessage(), "KEYSTORE_ERROR", ex);
            }
        }
    }

    public void loadCredentials(PluginCall call) {
        JSObject empty = new JSObject();
        empty.put("username", JSONObject.NULL);
        empty.put("password", JSONObject.NULL);

        String rawRequested = call.getString("username");
        String requested = rawRequested != null ? rawRequested.trim() : "";

        synchronized (vaultLock) {
            try {
                CredentialVault vault = readCredentialVaultLocked();
                String target = !requested.isEmpty() ? requested : vault.activeUsername;
                if (target == null || target.isEmpty()) {
                    call.resolve(empty);
                    return;
                }
                String targetLower = target.toLowerCase(Locale.ROOT);
                for (VaultAccount acc : vault.accounts) {
                    if (acc.username.toLowerCase(Locale.ROOT).equals(targetLower)) {
                        JSObject out = new JSObject();
                        out.put("username", acc.username);
                        out.put("password", acc.password);
                        call.resolve(out);
                        return;
                    }
                }
                call.resolve(empty);
            } catch (Exception ex) {
                // Transient Keystore/binder failure (e.g. shortly after boot): reject so caller preserves vault for retry
                call.reject(
                    "無法存取憑證保險庫: " + (ex.getMessage() != null ? ex.getMessage() : ex.getClass().getSimpleName()),
                    "KEYSTORE_ERROR",
                    ex
                );
            }
        }
    }

    public void clearCredentials(PluginCall call) {
        boolean deactivateOnly = Boolean.TRUE.equals(call.getBoolean("deactivateOnly", false));
        String rawRequested = call.getString("username");
        String requested = rawRequested != null ? rawRequested.trim() : "";

        synchronized (vaultLock) {
            try {
                if (!deactivateOnly && requested.isEmpty()) {
                    deleteVaultLocked();
                    call.resolve();
                    return;
                }
                CredentialVault vault = readCredentialVaultLocked();
                if (vault.accounts.isEmpty()) {
                    deleteVaultLocked();
                    call.resolve();
                    return;
                }
                if (deactivateOnly) {
                    vault.activeUsername = null;
                } else {
                    String targetLower = requested.toLowerCase(Locale.ROOT);
                    for (int i = vault.accounts.size() - 1; i >= 0; i--) {
                        if (vault.accounts.get(i).username.toLowerCase(Locale.ROOT).equals(targetLower)) {
                            vault.accounts.remove(i);
                        }
                    }
                    if (vault.activeUsername != null
                        && vault.activeUsername.toLowerCase(Locale.ROOT).equals(targetLower)) {
                        vault.activeUsername = null;
                    }
                }
                writeCredentialVaultLocked(vault);
                call.resolve();
            } catch (Exception ex) {
                call.reject(
                    "無法更新憑證保險庫: " + (ex.getMessage() != null ? ex.getMessage() : ex.getClass().getSimpleName()),
                    "KEYSTORE_ERROR",
                    ex
                );
            }
        }
    }

    public void listSavedAccounts(PluginCall call) {
        synchronized (vaultLock) {
            try {
                CredentialVault vault = readCredentialVaultLocked();
                JSArray accountsArr = new JSArray();
                for (VaultAccount acc : vault.accounts) {
                    accountsArr.put(acc.username);
                }
                JSObject out = new JSObject();
                out.put("accounts", accountsArr);
                out.put("activeUsername", vault.activeUsername != null ? vault.activeUsername : JSONObject.NULL);
                call.resolve(out);
            } catch (Exception ex) {
                call.reject(
                    "無法存取憑證保險庫: " + (ex.getMessage() != null ? ex.getMessage() : ex.getClass().getSimpleName()),
                    "KEYSTORE_ERROR",
                    ex
                );
            }
        }
    }
}
