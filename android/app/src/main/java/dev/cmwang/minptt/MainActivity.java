package dev.cmwang.minptt;

import android.content.Intent;
import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    private static void stripStaleDeepLinkIntent(Intent intent, boolean isRecreated) {
        if (
            intent != null &&
            (isRecreated || (intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) &&
            Intent.ACTION_VIEW.equals(intent.getAction()) &&
            intent.getData() != null
        ) {
            intent.setAction(Intent.ACTION_MAIN);
            intent.setData(null);
        }
    }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Prevent Android Recents and Activity recreation (e.g. fontScale change) from replaying a stale ACTION_VIEW deep link.
        stripStaleDeepLinkIntent(getIntent(), savedInstanceState != null);
        registerPlugin(PttNativePlugin.class);
        super.onCreate(savedInstanceState);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        stripStaleDeepLinkIntent(intent, false);
        setIntent(intent);
        super.onNewIntent(intent);
    }
}
