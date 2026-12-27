package id.tactiledrop.app;

import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
  @Override
  public void onCreate(Bundle savedInstanceState) {
    registerPlugin(TactileLocalTransferPlugin.class);
    super.onCreate(savedInstanceState);
    handleIncomingIntent(getIntent());
  }

  @Override
  protected void onNewIntent(Intent intent) {
    super.onNewIntent(intent);
    setIntent(intent);
    handleIncomingIntent(intent);
  }

  private void handleIncomingIntent(Intent intent) {
    if (intent == null) return;
    String action = intent.getAction();
    if (Intent.ACTION_VIEW.equals(action)) {
      Uri data = intent.getData();
      if (data != null && "hayyandrop".equals(data.getScheme()) && "online".equals(data.getHost())) {
        TactileLocalTransferPlugin.handleOnlineDeepLink(data.getQueryParameter("room"));
      }
      return;
    }
    if (Intent.ACTION_SEND.equals(action) || Intent.ACTION_SEND_MULTIPLE.equals(action)) {
      TactileLocalTransferPlugin.handleIncomingShareIntent(getApplicationContext(), intent);
    }
  }
}
