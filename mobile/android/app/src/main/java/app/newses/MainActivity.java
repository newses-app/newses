package app.newses;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import app.newses.background.BackgroundSyncPlugin;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // App-local plugins register before the bridge starts.
        registerPlugin(ShareTargetPlugin.class);
        registerPlugin(BackgroundSyncPlugin.class);
        super.onCreate(savedInstanceState);
        // SystemBars passes the page the safe areas only with this on.
        EdgeToEdge.enable(this);
    }
}
