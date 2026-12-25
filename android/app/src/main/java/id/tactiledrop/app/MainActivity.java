package id.tactiledrop.app;

import android.app.DownloadManager;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.os.Environment;
import android.webkit.URLUtil;
import android.webkit.WebView;
import android.widget.Toast;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
  @Override
  public void onCreate(Bundle savedInstanceState) {
    registerPlugin(TactileLocalTransferPlugin.class);
    super.onCreate(savedInstanceState);

    if (this.bridge != null && this.bridge.getWebView() != null) {
      WebView webView = this.bridge.getWebView();
      webView.setDownloadListener((url, userAgent, contentDisposition, mimetype, contentLength) -> {
        try {
          String filename = URLUtil.guessFileName(url, contentDisposition, mimetype);
          DownloadManager.Request request = new DownloadManager.Request(Uri.parse(url));
          request.setMimeType(mimetype);
          request.addRequestHeader("User-Agent", userAgent);
          request.setTitle(filename);
          request.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
          request.setDestinationInExternalPublicDir(
            Environment.DIRECTORY_DOWNLOADS,
            "HayyanDrop/" + filename
          );
          DownloadManager dm = (DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE);
          if (dm != null) {
            dm.enqueue(request);
            Toast.makeText(this, "Mengunduh " + filename + " ke Downloads/HayyanDrop", Toast.LENGTH_SHORT).show();
          }
        } catch (Exception ignored) {}
      });
    }

    extractAndForwardDeepLink(getIntent());
  }

  @Override
  protected void onNewIntent(Intent intent) {
    super.onNewIntent(intent);
    setIntent(intent);
    extractAndForwardDeepLink(intent);
  }

  private void extractAndForwardDeepLink(Intent intent) {
    if (intent == null) return;
    Uri data = intent.getData();
    if (data == null) return;
    if ("hayyandrop".equalsIgnoreCase(data.getScheme()) && "online".equalsIgnoreCase(data.getHost())) {
      String room = data.getQueryParameter("room");
      TactileLocalTransferPlugin.handleOnlineDeepLink(room);
    }
  }
}
