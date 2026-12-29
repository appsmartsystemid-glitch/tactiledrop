import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const nativePluginSource = path.join(root, 'native', 'android', 'TactileLocalTransferPlugin.java');
const androidPluginTarget = path.join(
  root,
  'android',
  'app',
  'src',
  'main',
  'java',
  'id',
  'tactiledrop',
  'app',
  'TactileLocalTransferPlugin.java'
);
const manifestPath = path.join(root, 'android', 'app', 'src', 'main', 'AndroidManifest.xml');

if (fs.existsSync(nativePluginSource) && fs.existsSync(path.dirname(androidPluginTarget))) {
  fs.copyFileSync(nativePluginSource, androidPluginTarget);
}
const mainActivityPath = path.join(
  root,
  'android',
  'app',
  'src',
  'main',
  'java',
  'id',
  'tactiledrop',
  'app',
  'MainActivity.java'
);

if (fs.existsSync(manifestPath)) {
  let manifest = fs.readFileSync(manifestPath, 'utf8');
  const permissions = [
    '<uses-permission android:name="android.permission.INTERNET" />',
    '<uses-permission android:name="android.permission.CAMERA" />',
    '<uses-permission android:name="android.permission.ACCESS_FINE_LOCATION" />',
    '<uses-permission android:name="android.permission.ACCESS_COARSE_LOCATION" />',
    '<uses-permission android:name="android.permission.ACCESS_WIFI_STATE" />',
    '<uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" />',
    '<uses-permission android:name="android.permission.CHANGE_WIFI_MULTICAST_STATE" />',
    '<uses-permission android:name="android.permission.READ_MEDIA_IMAGES" />',
    '<uses-permission android:name="android.permission.READ_MEDIA_VIDEO" />',
    '<uses-permission android:name="android.permission.WRITE_EXTERNAL_STORAGE" android:maxSdkVersion="29" />',
    '<uses-feature android:name="android.hardware.camera" android:required="false" />'
  ];

  for (const perm of permissions) {
    if (!manifest.includes(perm)) {
      manifest = manifest.replace('</manifest>', `    ${perm}\n</manifest>`);
    }
  }

  if (!manifest.includes('android:usesCleartextTraffic="true"')) {
    manifest = manifest.replace(
      '<application',
      '<application\n        android:usesCleartextTraffic="true"'
    );
  }
  if (!manifest.includes('android:scheme="hayyandrop"')) {
    const deepLinkFilter =
      '            <intent-filter>\n' +
      '                <action android:name="android.intent.action.VIEW" />\n' +
      '                <category android:name="android.intent.category.DEFAULT" />\n' +
      '                <category android:name="android.intent.category.BROWSABLE" />\n' +
      '                <data android:scheme="hayyandrop" android:host="online" />\n' +
      '            </intent-filter>\n        </activity>';
    manifest = manifest.replace('        </activity>', deepLinkFilter);
  }
  if (!manifest.includes('android.intent.action.SEND')) {
    const shareFilters =
      '            <intent-filter>\n' +
      '                <action android:name="android.intent.action.SEND" />\n' +
      '                <category android:name="android.intent.category.DEFAULT" />\n' +
      '                <data android:mimeType="*/*" />\n' +
      '            </intent-filter>\n\n' +
      '            <intent-filter>\n' +
      '                <action android:name="android.intent.action.SEND_MULTIPLE" />\n' +
      '                <category android:name="android.intent.category.DEFAULT" />\n' +
      '                <data android:mimeType="*/*" />\n' +
      '            </intent-filter>\n        </activity>';
    manifest = manifest.replace('        </activity>', shareFilters);
  }
  if (!manifest.includes('com.whatsapp')) {
    const queriesBlock =
      '    <queries>\n' +
      '        <package android:name="com.whatsapp" />\n' +
      '        <package android:name="com.whatsapp.w4b" />\n' +
      '    </queries>\n</manifest>';
    manifest = manifest.replace('</manifest>', queriesBlock);
  }
  fs.writeFileSync(manifestPath, manifest, 'utf8');
}

if (fs.existsSync(mainActivityPath)) {
  const desiredMainActivity = `package id.tactiledrop.app;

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
`;
  fs.writeFileSync(mainActivityPath, desiredMainActivity, 'utf8');
}
