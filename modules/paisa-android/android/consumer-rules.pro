# pdfbox-android: optional JPEG2000 codec is not bundled; fonts/encodings are loaded reflectively.
-dontwarn com.gemalto.jp2.**
-keep class com.tom_roush.pdfbox.** { *; }
-keep class com.tom_roush.fontbox.** { *; }
# Certificate-encrypted PDFs (bcpkix CMS) are not supported; bank statements use passwords.
-dontwarn org.bouncycastle.cms.**
-dontwarn org.bouncycastle.asn1.cms.**
-dontwarn org.bouncycastle.cert.**
