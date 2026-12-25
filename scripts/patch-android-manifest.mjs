import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const manifestPath = path.join(root, 'android', 'app', 'src', 'main', 'AndroidManifest.xml');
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
  fs.writeFileSync(manifestPath, manifest, 'utf8');
}

if (fs.existsSync(mainActivityPath)) {
  let activity = fs.readFileSync(mainActivityPath, 'utf8');
  if (!activity.includes('TactileLocalTransferPlugin')) {
    activity = activity.replace(
      'public class MainActivity extends BridgeActivity {}',
      `import android.os.Bundle;\n\npublic class MainActivity extends BridgeActivity {\n  @Override\n  public void onCreate(Bundle savedInstanceState) {\n    registerPlugin(TactileLocalTransferPlugin.class);\n    super.onCreate(savedInstanceState);\n  }\n}`
    );
    fs.writeFileSync(mainActivityPath, activity, 'utf8');
  }
}
