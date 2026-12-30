package dev.cmwang.minptt;

import static dev.cmwang.minptt.PttNativeUrlGuards.*;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.browser.customtabs.CustomTabColorSchemeParams;
import androidx.browser.customtabs.CustomTabsClient;
import androidx.browser.customtabs.CustomTabsIntent;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;

final class PttNativeSystemHelper {

    private final PttNativePlugin plugin;

    PttNativeSystemHelper(@NonNull PttNativePlugin plugin) {
        this.plugin = plugin;
    }

    private static boolean isPttWebHost(@Nullable String host) {
        if (host == null) return false;
        String lower = host.trim().toLowerCase(Locale.ROOT);
        return "www.ptt.cc".equals(lower) || "ptt.cc".equals(lower);
    }

    private static void addIfExternalBrowser(
        @NonNull LinkedHashSet<String> out,
        @Nullable ResolveInfo info,
        @NonNull String selfPackage
    ) {
        if (info == null || info.activityInfo == null || !info.activityInfo.exported) return;
        String pkg = info.activityInfo.packageName;
        if (pkg == null || pkg.isEmpty() || pkg.equals(selfPackage) || "android".equals(pkg)) return;
        out.add(pkg);
    }

    @SuppressWarnings("deprecation")
    private static List<String> resolveExternalBrowserPackages(@NonNull Context context) {
        PackageManager pm = context.getPackageManager();
        String selfPackage = context.getPackageName();
        Intent probeIntent = new Intent(Intent.ACTION_VIEW, Uri.parse("https://example.com/"));
        probeIntent.addCategory(Intent.CATEGORY_BROWSABLE);

        LinkedHashSet<String> packages = new LinkedHashSet<>();
        ResolveInfo defaultInfo = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
            ? pm.resolveActivity(probeIntent, PackageManager.ResolveInfoFlags.of(PackageManager.MATCH_DEFAULT_ONLY))
            : pm.resolveActivity(probeIntent, PackageManager.MATCH_DEFAULT_ONLY);
        addIfExternalBrowser(packages, defaultInfo, selfPackage);

        List<ResolveInfo> resolved = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
            ? pm.queryIntentActivities(probeIntent, PackageManager.ResolveInfoFlags.of(PackageManager.MATCH_ALL))
            : pm.queryIntentActivities(probeIntent, PackageManager.MATCH_ALL);
        for (ResolveInfo info : resolved) {
            addIfExternalBrowser(packages, info, selfPackage);
        }
        return new ArrayList<>(packages);
    }

    public void openBrowser(PluginCall call) {
        String safeUrl = sanitizeExternalUrl(call.getString("url"));
        if (safeUrl == null) {
            call.reject("Invalid external URL", ERR_INVALID_URL);
            return;
        }
        Activity activity = plugin.getActivity();
        if (activity == null) {
            call.reject("No active activity");
            return;
        }
        activity.runOnUiThread(() -> {
            Uri uri = Uri.parse(safeUrl);
            boolean isPttLink = isPttWebHost(uri.getHost());
            String customTabPkg = null;
            String fallbackBrowserPkg = null;
            if (isPttLink) {
                // When MinPtt is enabled as the user's handler for www.ptt.cc/ptt.cc, explicitly
                // target an external browser package so "Open in browser" cannot self-loop.
                List<String> browserPackages = resolveExternalBrowserPackages(activity);
                fallbackBrowserPkg = browserPackages.isEmpty() ? null : browserPackages.get(0);
                if (!browserPackages.isEmpty()) {
                    String preferred = CustomTabsClient.getPackageName(activity, browserPackages, false);
                    if (
                        preferred != null &&
                        !preferred.equals(activity.getPackageName()) &&
                        !"android".equals(preferred)
                    ) {
                        customTabPkg = preferred;
                    } else {
                        customTabPkg = fallbackBrowserPkg;
                    }
                }
                if (customTabPkg == null && fallbackBrowserPkg == null) {
                    call.reject("找不到可用的外部瀏覽器", "NO_BROWSER");
                    return;
                }
            }
            try {
                CustomTabColorSchemeParams darkParams = new CustomTabColorSchemeParams.Builder()
                    .setToolbarColor(Color.parseColor("#111722"))
                    .build();
                CustomTabsIntent customTabsIntent = new CustomTabsIntent.Builder()
                    .setDefaultColorSchemeParams(darkParams)
                    .setShowTitle(true)
                    .setUrlBarHidingEnabled(true)
                    .build();
                if (customTabPkg != null) {
                    customTabsIntent.intent.setPackage(customTabPkg);
                }
                customTabsIntent.launchUrl(activity, uri);
                call.resolve();
            } catch (Exception ex) {
                if (isPttLink && fallbackBrowserPkg == null) {
                    call.reject("找不到可用的外部瀏覽器", "NO_BROWSER");
                    return;
                }
                try {
                    Intent fallback = new Intent(Intent.ACTION_VIEW, uri);
                    if (fallbackBrowserPkg != null) {
                        fallback.setPackage(fallbackBrowserPkg);
                    }
                    activity.startActivity(fallback);
                    call.resolve();
                } catch (Exception inner) {
                    call.reject("無法開啟連結: " + inner.getMessage(), inner);
                }
            }
        });
    }

    public void copyToClipboard(PluginCall call) {
        String text = call.getString("text", "");
        Context ctx = plugin.getContext();
        if (ctx == null) {
            call.reject("No active context");
            return;
        }
        try {
            ClipboardManager cm = (ClipboardManager) ctx.getSystemService(Context.CLIPBOARD_SERVICE);
            if (cm == null) {
                call.reject("Clipboard service unavailable");
                return;
            }
            cm.setPrimaryClip(ClipData.newPlainText("MinPtt", text != null ? text : ""));
            JSObject result = new JSObject();
            result.put("copied", true);
            call.resolve(result);
        } catch (Exception ex) {
            call.reject("Failed to copy text", ex);
        }
    }

    public void share(PluginCall call) {
        String title = call.getString("title", "");
        String text = call.getString("text", "");
        String url = call.getString("url", "");
        Activity activity = plugin.getActivity();
        if (activity == null) {
            call.reject("No active activity");
            return;
        }
        String trimmedTitle = title != null ? title.trim() : "";
        String trimmedText = text != null ? text.trim() : "";
        String safeUrl = (url != null && !url.trim().isEmpty()) ? sanitizeExternalUrl(url) : null;
        StringBuilder body = new StringBuilder();
        if (trimmedText.isEmpty()) {
            if (!trimmedTitle.isEmpty()) {
                body.append(trimmedTitle);
            }
        } else if (trimmedTitle.isEmpty() || trimmedText.equals(trimmedTitle)) {
            body.append(trimmedText);
        } else {
            body.append(trimmedTitle).append("\n").append(trimmedText);
        }
        if (safeUrl != null) {
            if (body.length() > 0) body.append("\n");
            body.append(safeUrl);
        }
        if (body.length() == 0) {
            call.reject("Nothing to share", ERR_INVALID_ARGUMENT);
            return;
        }
        final String shareSubject = trimmedTitle;
        final String shareBody = body.toString();
        activity.runOnUiThread(() -> {
            try {
                Intent sendIntent = new Intent(Intent.ACTION_SEND);
                sendIntent.setType("text/plain");
                if (!shareSubject.isEmpty()) {
                    sendIntent.putExtra(Intent.EXTRA_SUBJECT, shareSubject);
                }
                sendIntent.putExtra(Intent.EXTRA_TEXT, shareBody);
                activity.startActivity(Intent.createChooser(sendIntent, "分享文章"));
                call.resolve();
            } catch (Exception ex) {
                call.reject("無法開啟分享視窗: " + ex.getMessage(), ex);
            }
        });
    }

    private static String normalizeManufacturerName(@Nullable String raw) {
        if (raw == null) return "";
        String trimmed = raw.trim();
        if (trimmed.isEmpty()) return "";
        switch (trimmed.toLowerCase(Locale.ROOT)) {
            case "google":
                return "Google";
            case "samsung":
                return "Samsung";
            case "sony":
                return "Sony";
            case "xiaomi":
                return "Xiaomi";
            case "redmi":
                return "Redmi";
            case "poco":
                return "POCO";
            case "asus":
                return "ASUS";
            case "oneplus":
                return "OnePlus";
            case "oppo":
                return "OPPO";
            case "vivo":
                return "vivo";
            case "iqoo":
                return "iQOO";
            case "realme":
                return "realme";
            case "nothing":
                return "Nothing";
            case "motorola":
                return "Motorola";
            case "htc":
                return "HTC";
            case "lg":
            case "lge":
                return "LG";
            case "huawei":
                return "HUAWEI";
            case "honor":
                return "HONOR";
            case "sharp":
                return "SHARP";
            case "zte":
                return "ZTE";
            case "tcl":
                return "TCL";
            default:
                return trimmed.substring(0, 1).toUpperCase(Locale.ROOT) + trimmed.substring(1);
        }
    }

    private static boolean startsWithBrandToken(@NonNull String model, @NonNull String brand) {
        if (brand.isEmpty()) return false;
        String lowerModel = model.toLowerCase(Locale.ROOT);
        String lowerBrand = brand.toLowerCase(Locale.ROOT);
        if (!lowerModel.startsWith(lowerBrand)) return false;
        if (lowerModel.length() == lowerBrand.length()) return true;
        char next = lowerModel.charAt(lowerBrand.length());
        return next == ' ' || next == '-' || next == '_';
    }

    private static String formatAndroidDisplayModel(@Nullable String rawManufacturer, @Nullable String rawModel) {
        String brand = normalizeManufacturerName(rawManufacturer);
        String model = rawModel != null ? rawModel.trim() : "";
        if (model.isEmpty()) {
            return brand.isEmpty() ? "Android" : brand;
        }
        if (brand.isEmpty()) {
            return model;
        }
        String rawMfgTrimmed = rawManufacturer != null ? rawManufacturer.trim() : "";
        if (startsWithBrandToken(model, brand)) {
            return brand + model.substring(brand.length());
        }
        if (!rawMfgTrimmed.isEmpty() && startsWithBrandToken(model, rawMfgTrimmed)) {
            return brand + model.substring(rawMfgTrimmed.length());
        }
        return brand + " " + model;
    }

    public void getDeviceInfo(PluginCall call) {
        String rawManufacturer = Build.MANUFACTURER != null ? Build.MANUFACTURER.trim() : "";
        String displayModel = formatAndroidDisplayModel(rawManufacturer, Build.MODEL);
        JSObject out = new JSObject();
        out.put("platform", "android");
        out.put("model", displayModel);
        out.put("manufacturer", rawManufacturer);
        call.resolve(out);
    }

    public void setSystemBarBackground(PluginCall call) {
        String raw = call.getString("color", "");
        String trimmed = raw != null ? raw.trim() : "";
        if (!trimmed.matches("^#[0-9A-Fa-f]{6}$")) {
            call.reject("Invalid hex color", "INVALID_ARGUMENT");
            return;
        }
        final int color;
        try {
            color = Color.parseColor(trimmed);
        } catch (IllegalArgumentException ex) {
            call.reject("Invalid hex color", "INVALID_ARGUMENT", ex);
            return;
        }
        Activity activity = plugin.getActivity();
        if (activity == null) {
            call.resolve();
            return;
        }
        activity.runOnUiThread(() -> {
            if (activity.getWindow() != null) {
                activity.getWindow().getDecorView().setBackgroundColor(color);
            }
            call.resolve();
        });
    }
}
