package dev.cmwang.minptt;

import android.content.Intent;
import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    private static void stripHistoryDeepLinkIntent(Intent intent) {
        if (
            intent != null &&
            (intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0 &&
            Intent.ACTION_VIEW.equals(intent.getAction()) &&
            intent.getData() != null
        ) {
            intent.setAction(Intent.ACTION_MAIN);
            intent.setData(null);
        }
    }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Prevent Android Recents from replaying a stale ACTION_VIEW deep link after process death.
        stripHistoryDeepLinkIntent(getIntent());
        registerPlugin(PttNativePlugin.class);
        super.onCreate(savedInstanceState);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        stripHistoryDeepLinkIntent(intent);
        super.onNewIntent(intent);
    }
}
