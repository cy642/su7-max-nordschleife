"""Package the self-contained game using JDK 17+ and the Android 35 SDK."""
import argparse
import os
import subprocess
import tempfile
import zipfile
import xml.etree.ElementTree as ET
from pathlib import Path

VERSION_CODE = "16"
VERSION_NAME = "3.5.5"
# Preserve upgrades from the first side-by-side window build.
WINDOW_SIGNER = "71c9d4e1668608d237da1c71b0ec056359338e3cb82da69f94868f3f7207fbf0"

here = Path(__file__).resolve().parent
parser = argparse.ArgumentParser()
parser.add_argument("output", type=Path)
parser.add_argument("--debug", action="store_true", help="Sign with a local debug keystore instead of release key")
variant = parser.add_mutually_exclusive_group()
variant.add_argument("--classic", action="store_true", help="Use the older package ID and its APK updater")
variant.add_argument("--window-preview", action="store_true", help=argparse.SUPPRESS)  # old build command
args = parser.parse_args()

sdk = Path(os.environ["ANDROID_HOME"])
jdk = Path(os.environ["JAVA_HOME"]) / "bin"
bt = sdk / "build-tools" / "35.0.0"
android = sdk / "platforms" / "android-35" / "android.jar"
windows = os.name == "nt"

def tool(folder, name):
    suffix = (".bat" if name in ("apksigner", "d8") else ".exe") if windows else ""
    return str(folder / (name + suffix))

def run(*command):
    subprocess.run([str(arg) for arg in command], check=True)

if args.debug:
    keystore = None
    key_alias = "androiddebugkey"
    key_pass = "pass:android"
else:
    keystore = Path(os.environ.get("NORDRUN_KEYSTORE", "")).resolve()
    key_alias = os.environ.get("NORDRUN_KEY_ALIAS", "nordrun")
    key_pass = "env:NORDRUN_KEY_PASSWORD"
    if not os.environ.get("NORDRUN_KEY_PASSWORD") or not keystore.is_file():
        parser.error("Set NORDRUN_KEYSTORE and NORDRUN_KEY_PASSWORD to your signing key (or pass --debug).")

with tempfile.TemporaryDirectory() as tmp:
    temp = Path(tmp)
    if args.debug:
        home_ks = (Path.home() / ".android" / "debug.keystore").resolve()
        try:
            if home_ks.is_file():
                home_ks.read_bytes()[:1]
                keystore = home_ks
        except OSError:
            keystore = None
        if keystore is None:
            keystore = temp / "debug.keystore"
            run(tool(jdk, "keytool"), "-genkeypair", "-keystore", keystore,
                "-storepass", "android", "-alias", key_alias, "-keypass", "android",
                "-keyalg", "RSA", "-keysize", "2048", "-validity", "10000",
                "-dname", "CN=Android Debug,O=Android,C=US")
    classes, dex = temp / "classes", temp / "dex"
    classes.mkdir()
    dex.mkdir()
    resources, apk = temp / "res.zip", temp / "base.apk"
    run(tool(bt, "aapt2"), "compile", "--dir", here / "res", "-o", resources)
    manifest = here / "AndroidManifest.xml"
    if not args.classic:
        # The public window edition uses web updates only, without APK installer access.
        xml = ET.parse(manifest)
        root = xml.getroot()
        attr = "{http://schemas.android.com/apk/res/android}"
        app = root.find("application")
        package = root.get("package")
        root.set("package", package + ".window")
        app.set(attr + "label", "北环竞速·小窗")
        activity = app.find("activity")
        activity.set(attr + "name", package + activity.get(attr + "name"))
        app.remove(app.find("provider"))
        for permission in root.findall("uses-permission"):
            if permission.get(attr + "name") == "android.permission.REQUEST_INSTALL_PACKAGES":
                root.remove(permission)
        manifest = temp / "AndroidManifest.xml"
        xml.write(manifest, encoding="utf-8", xml_declaration=True)
    run(tool(bt, "aapt2"), "link", "--manifest", manifest, "-I", android,
        "--min-sdk-version", "28", "--target-sdk-version", "35", "--version-code", VERSION_CODE,
        "--version-name", VERSION_NAME, "-o", apk, resources)
    commit = ""
    try:
        commit = subprocess.check_output(
            ["git", "-C", str(here.parent), "rev-parse", "HEAD"], text=True
        ).strip()
    except Exception:
        commit = ""
    build_info = temp / "BuildInfo.java"
    build_info.write_text(
        f'package io.github.cy642.nordrun;\nfinal class BuildInfo {{ static final String COMMIT = "{commit}"; '
        f'static final boolean WEB_ONLY = {str(not args.classic).lower()}; }}\n',
        encoding="utf-8",
    )
    run(tool(jdk, "javac"), "-encoding", "UTF-8", "-source", "8", "-target", "8",
        "-classpath", android, "-d", classes, *sorted(here.glob("*.java")), build_info)
    with zipfile.ZipFile(temp / "code.jar", "w", compression=zipfile.ZIP_STORED) as jar_bundle:
        for cls in sorted(classes.rglob("*.class")):
            jar_bundle.write(cls, cls.relative_to(classes).as_posix())
    run(tool(bt, "d8"), "--lib", android, "--min-api", "28", "--output", dex, temp / "code.jar")
    with zipfile.ZipFile(apk, "a", compression=zipfile.ZIP_DEFLATED) as bundle:
        bundle.write(dex / "classes.dex", "classes.dex")
        bundle.write(here.parent / "index.html", "assets/index.html")
    run(tool(bt, "zipalign"), "-p", "4", apk, temp / "aligned.apk")
    args.output.parent.mkdir(parents=True, exist_ok=True)
    run(tool(bt, "apksigner"), "sign", "--ks", keystore, "--ks-key-alias", key_alias,
        "--ks-pass", key_pass, "--v4-signing-enabled", "false",
        "--out", args.output, temp / "aligned.apk")
    verification = subprocess.check_output(
        [tool(bt, "apksigner"), "verify", "--verbose", "--print-certs", str(args.output)]
    ).decode("utf-8", errors="replace")
    print(verification)
    if not args.debug and not args.classic and f"certificate SHA-256 digest: {WINDOW_SIGNER}" not in verification:
        raise SystemExit("Signing certificate does not match the installed window edition. Do not publish.")
