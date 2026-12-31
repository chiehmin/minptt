package dev.cmwang.minptt;

import static dev.cmwang.minptt.PttNativeUrlGuards.*;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.content.pm.verify.domain.DomainVerificationManager;
import android.content.pm.verify.domain.DomainVerificationUserState;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.browser.customtabs.CustomTabColorSchemeParams;
import androidx.browser.customtabs.CustomTabsClient;
import androidx.browser.customtabs.CustomTabsIntent;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;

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

    private static boolean isSystemResolverPackage(@Nullable String pkg) {
        return "android".equals(pkg) || "com.android.intentresolver".equals(pkg);
    }

    private static void addIfExternalBrowser(
        @NonNull LinkedHashSet<String> out,
        @Nullable ResolveInfo info,
        @NonNull String selfPackage
    ) {
        if (info == null || info.activityInfo == null || !info.activityInfo.exported) return;
        String pkg = info.activityInfo.packageName;
        if (pkg == null || pkg.isEmpty() || pkg.equals(selfPackage) || isSystemResolverPackage(pkg)) return;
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

        int queryFlags = PackageManager.MATCH_DEFAULT_ONLY | PackageManager.MATCH_ALL;
        List<ResolveInfo> resolved = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
            ? pm.queryIntentActivities(probeIntent, PackageManager.ResolveInfoFlags.of(queryFlags))
            : pm.queryIntentActivities(probeIntent, queryFlags);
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
            if (activity.isFinishing() || activity.isDestroyed()) {
                call.reject("No active activity");
                return;
            }
            Uri uri = Uri.parse(safeUrl);
            boolean isPttLink = isPttWebHost(uri.getHost());
            List<String> browserPackages = new ArrayList<>();
            String customTabPkg = null;
            if (isPttLink) {
                try {
                    // When MinPtt is enabled as the user's handler for www.ptt.cc/ptt.cc, explicitly
                    // target an external browser package so "Open in browser" cannot self-loop.
                    browserPackages = resolveExternalBrowserPackages(activity);
                    if (!browserPackages.isEmpty()) {
                        String preferred = CustomTabsClient.getPackageName(activity, browserPackages, false);
                        if (
                            preferred != null &&
                            !preferred.equals(activity.getPackageName()) &&
                            !isSystemResolverPackage(preferred)
                        ) {
                            customTabPkg = preferred;
                        } else {
                            customTabPkg = browserPackages.get(0);
                        }
                    }
                } catch (Exception ex) {
                    call.reject("無法查詢外部瀏覽器: " + ex.getMessage(), ex);
                    return;
                }
                if (customTabPkg == null) {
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
                if (isPttLink) {
                    Exception lastErr = ex;
                    for (String pkg : browserPackages) {
                        try {
                            Intent fallback = new Intent(Intent.ACTION_VIEW, uri);
                            fallback.addCategory(Intent.CATEGORY_BROWSABLE);
                            fallback.setPackage(pkg);
                            activity.startActivity(fallback);
                            call.resolve();
                            return;
                        } catch (Exception inner) {
                            lastErr = inner;
                        }
                    }
                    call.reject("找不到可用的外部瀏覽器", "NO_BROWSER", lastErr);
                    return;
                }
                try {
                    Intent fallback = new Intent(Intent.ACTION_VIEW, uri);
                    activity.startActivity(fallback);
                    call.resolve();
                } catch (ActivityNotFoundException inner) {
                    call.reject("找不到可用的外部瀏覽器", "NO_BROWSER", inner);
                } catch (Exception inner) {
                    call.reject("無法開啟連結: " + inner.getMessage(), inner);
                }
            }
        });
    }

    public void getAppLinkStatus(PluginCall call) {
        JSObject fallback = new JSObject();
        fallback.put("supported", false);
        fallback.put("linkHandlingAllowed", true);
        fallback.put("enabled", false);
        fallback.put("allEnabled", false);
        fallback.put("enabledDomains", new JSArray());

        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
            call.resolve(fallback);
            return;
        }
        Context ctx = plugin.getContext();
        if (ctx == null) {
            call.resolve(fallback);
            return;
        }
        try {
            DomainVerificationManager manager = ctx.getSystemService(DomainVerificationManager.class);
            if (manager == null) {
                call.resolve(fallback);
                return;
            }
            DomainVerificationUserState userState = manager.getDomainVerificationUserState(ctx.getPackageName());
            if (userState == null) {
                call.resolve(fallback);
                return;
            }
            boolean allowed = userState.isLinkHandlingAllowed();
            Map<String, Integer> hostMap = userState.getHostToStateMap();
            String[] targets = new String[] { "www.ptt.cc", "ptt.cc" };
            JSArray enabledDomains = new JSArray();
            boolean wwwEnabled = false;
            boolean pttEnabled = false;
            for (String host : targets) {
                Integer state = hostMap.get(host);
                boolean active =
                    state != null &&
                    (state == DomainVerificationUserState.DOMAIN_STATE_SELECTED ||
                        state == DomainVerificationUserState.DOMAIN_STATE_VERIFIED);
                if (active) {
                    enabledDomains.put(host);
                    if ("www.ptt.cc".equals(host)) wwwEnabled = true;
                    if ("ptt.cc".equals(host)) pttEnabled = true;
                }
            }
            JSObject out = new JSObject();
            out.put("supported", true);
            out.put("linkHandlingAllowed", allowed);
            out.put("enabled", allowed && wwwEnabled);
            out.put("allEnabled", allowed && wwwEnabled && pttEnabled);
            out.put("enabledDomains", enabledDomains);
            call.resolve(out);
        } catch (Exception ex) {
            call.resolve(fallback);
        }
    }

    public void openAppLinkSettings(PluginCall call) {
        Activity activity = plugin.getActivity();
        if (activity == null) {
            call.reject("No active activity");
            return;
        }
        activity.runOnUiThread(() -> {
            if (activity.isFinishing() || activity.isDestroyed()) {
                call.reject("No active activity");
                return;
            }
            Uri packageUri = Uri.fromParts("package", activity.getPackageName(), null);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                try {
                    Intent intent = new Intent(Settings.ACTION_APP_OPEN_BY_DEFAULT_SETTINGS, packageUri);
                    activity.startActivity(intent);
                    JSObject out = new JSObject();
                    out.put("target", "open_by_default");
                    call.resolve(out);
                    return;
                } catch (Exception ignored) {
                    // Fall through to App Info details on OEM ROMs lacking the dedicated screen
                }
            }
            try {
                Intent fallback = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, packageUri);
                activity.startActivity(fallback);
                JSObject out = new JSObject();
                out.put("target", "app_details");
                call.resolve(out);
            } catch (Exception ex) {
                call.reject("無法開啟系統設定: " + ex.getMessage(), ex);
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
            if (activity.isFinishing() || activity.isDestroyed()) {
                call.reject("No active activity", "SHARE_FAILED");
                return;
            }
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

    @Nullable
    private volatile Integer lastSystemBarColor = null;

    void reapplySystemBarBackground() {
        final Integer color = lastSystemBarColor;
        if (color == null) return;
        Activity activity = plugin.getActivity();
        if (activity == null || activity.isFinishing() || activity.isDestroyed()) return;
        activity.runOnUiThread(() -> {
            if (activity.isFinishing() || activity.isDestroyed() || activity.getWindow() == null) return;
            // Post so this runs after Capacitor's SystemBars.handleOnConfigurationChanged regardless of plugin order.
            activity.getWindow().getDecorView().post(() -> {
                if (activity.isFinishing() || activity.isDestroyed() || activity.getWindow() == null) return;
                Integer latest = lastSystemBarColor;
                if (latest != null) {
                    activity.getWindow().getDecorView().setBackgroundColor(latest);
                }
            });
        });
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
        lastSystemBarColor = color;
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
