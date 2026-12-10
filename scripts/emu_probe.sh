#!/usr/bin/env bash
PKG=com.smartech.smartech_academy.test
APK=build/app/outputs/flutter-apk/app-release.apk
mkdir -p shots
adb wait-for-device
adb shell input keyevent 82 || true
sleep 2
adb install -r "$APK" 2>&1 | tee shots/install.txt
adb shell monkey -p "$PKG" -c android.intent.category.LAUNCHER 1 2>&1 | tail -3 | tee shots/launch.txt
sleep 35
adb exec-out screencap -p > shots/01-first-screen.png
adb shell dumpsys window 2>/dev/null | grep -E 'mCurrentFocus|mFocusedApp' | tee shots/focus.txt
adb logcat -d 2>/dev/null | tail -400 > shots/logcat.txt
