package app.familyallowance;

import static androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_WEAK;
import static androidx.biometric.BiometricManager.Authenticators.DEVICE_CREDENTIAL;

import androidx.annotation.NonNull;
import androidx.biometric.BiometricManager;
import androidx.biometric.BiometricPrompt;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** Asks for the phone's own fingerprint, face or PIN. */
@CapacitorPlugin(name = "DeviceLock")
public class DeviceLockPlugin extends Plugin {

    private static final int ALLOWED = BIOMETRIC_WEAK | DEVICE_CREDENTIAL;

    @PluginMethod
    public void available(PluginCall call) {
        int status = BiometricManager.from(getContext()).canAuthenticate(ALLOWED);
        call.resolve(new JSObject().put("available", status == BiometricManager.BIOMETRIC_SUCCESS));
    }

    @PluginMethod
    public void unlock(PluginCall call) {
        BiometricPrompt.PromptInfo info = new BiometricPrompt.PromptInfo.Builder()
            .setTitle("Family Allowance")
            .setAllowedAuthenticators(ALLOWED)
            .setConfirmationRequired(false)
            .build();
        BiometricPrompt.AuthenticationCallback callback = new BiometricPrompt.AuthenticationCallback() {
            @Override
            public void onAuthenticationSucceeded(@NonNull BiometricPrompt.AuthenticationResult result) {
                call.resolve(new JSObject().put("unlocked", true));
            }

            @Override
            public void onAuthenticationError(int code, @NonNull CharSequence message) {
                call.resolve(new JSObject().put("unlocked", false));
            }
        };
        getActivity().runOnUiThread(() ->
            new BiometricPrompt(getActivity(), ContextCompat.getMainExecutor(getContext()), callback).authenticate(info)
        );
    }
}
