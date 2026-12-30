"""Installs the APK on a running emulator and uses it like a person would:
open, press Start listening, allow the microphone, check that it listens."""
import re
import subprocess
import sys
import time
import xml.etree.ElementTree as ET


def adb(*args, check=True):
    return subprocess.run(["adb", *args], check=check, capture_output=True, timeout=120).stdout


def nodes():
    adb("shell", "rm", "-f", "/sdcard/ui.xml", check=False)
    adb("shell", "uiautomator", "dump", "/sdcard/ui.xml", check=False)
    raw = adb("exec-out", "cat", "/sdcard/ui.xml", check=False).decode("utf8", "replace")
    try:
        return [n.attrib for n in ET.fromstring(raw).iter("node")]
    except ET.ParseError:
        return []


def wait_for(pattern, seconds=60):
    print("waiting for", pattern, flush=True)
    seen = []
    end = time.time() + seconds
    while time.time() < end:
        found = nodes()
        for n in found:
            label = n.get("text") or n.get("content-desc") or ""
            if re.search(pattern, label):
                print("saw:", label)
                return n
        seen = [n.get("text") for n in found if n.get("text")] or seen
        if not found and adb("get-state", check=False).strip() != b"device":
            sys.exit(f"The emulated phone itself stopped while waiting for {pattern!r}")
        time.sleep(1)
    shot("smoke-failed.png")
    print(adb("logcat", "-d", "-t", "150", check=False).decode("utf8", "replace"))
    sys.exit(f"Never saw {pattern!r}. On screen: {seen}")


def tap(node):
    x1, y1, x2, y2 = map(int, re.findall(r"\d+", node["bounds"]))
    adb("shell", "input", "tap", str((x1 + x2) // 2), str((y1 + y2) // 2))


def shot(name):
    with open(name, "wb") as f:
        f.write(adb("exec-out", "screencap", "-p", check=False))


adb("install", "-r", sys.argv[1])
print("installed", flush=True)
adb("shell", "am", "start", "-W", "-n", "com.justdj.vinylbpm/.MainActivity")
start = wait_for(r"^Start listening$", 120)
top = int(re.findall(r"\d+", wait_for(r"^Vinyl BPM$")["bounds"])[1])
bars = adb("shell", "dumpsys", "window").decode("utf8", "replace")
bar = max([int(h) for h in re.findall(r"type=statusBars frame=\[0,0\]\[\d+,(\d+)\]", bars)] or [0])
print(f"title starts at {top}px, status bar ends at {bar}px")
if top < bar:
    sys.exit("The title is under the status bar")
tap(start)
tap(wait_for(r"(?i)^while using the app$"))
wait_for(r"^Listening|^No clear beat|^Nearly there|^Got it")
shot("smoke-listening.png")


def app_state():
    """What Android itself says: is the app stopped, and is anything recording?"""
    activity = adb("shell", "dumpsys", "activity", "activities").decode("utf8", "replace")
    resumed = re.findall(r"(?:topResumedActivity|mResumedActivity|ResumedActivity)[=:].*", activity)
    in_front = any("com.justdj.vinylbpm" in line for line in resumed)
    ops = adb("shell", "cmd", "appops", "get", "com.justdj.vinylbpm", "RECORD_AUDIO").decode("utf8", "replace")
    return in_front, "running" in ops, ops.strip()


in_front, recording, ops = app_state()
print(f"listening: in front {in_front}, recording {recording} ({ops})", flush=True)
adb("shell", "input", "keyevent", "KEYCODE_HOME")
left = time.time()
while app_state()[0]:
    if time.time() - left > 60:
        sys.exit("The app never left the screen")
    time.sleep(1)
print(f"left the app after {time.time() - left:.0f}s", flush=True)
left = time.time()
while app_state()[1]:
    if time.time() - left > 30:
        sys.exit("The microphone is still on 30 seconds after leaving the app")
    time.sleep(1)
print(f"microphone off: {app_state()[2]}", flush=True)
time.sleep(5)
adb("shell", "am", "start", "-W", "-n", "com.justdj.vinylbpm/.MainActivity")
wait_for(r"^Stopped because you left the app")
print("Smoke test passed")
