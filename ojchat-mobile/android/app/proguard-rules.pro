# Add project specific ProGuard rules here.
# By default, the flags in this file are appended to flags specified
# in /usr/local/Cellar/android-sdk/24.3.3/tools/proguard/proguard-android.txt
# You can edit the include path and order by changing the proguardFiles
# directive in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# Add any project specific keep options here:

# Keep rules for minified release builds (audit M17).
# Without these, flipping minifyEnabled on crashes webrtc/notifee/op-sqlite.
-keep class com.oney.** { *; }
-keep class app.notifee.** { *; }
-keep class com.op-engineering.** { *; }
-keep class com.facebook.react.** { *; }
-keep class com.swmansion.** { *; }
-keep class org.webrtc.** { *; }
-keep class io.flutter.** { *; }

-keepnames class * extends android.app.Application
-keepnames class * extends android.app.Service
-keepnames class * extends android.content.BroadcastReceiver
-keepnames class * extends android.content.ContentProvider

-keep class android.net.http.SSLCertificateSocketFactory
-keep class android.security.NetworkSecurityPolicy
