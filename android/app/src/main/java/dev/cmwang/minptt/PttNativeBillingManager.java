package dev.cmwang.minptt;

import android.app.Activity;
import android.content.Context;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import com.android.billingclient.api.BillingClient;
import com.android.billingclient.api.BillingClientStateListener;
import com.android.billingclient.api.BillingFlowParams;
import com.android.billingclient.api.BillingResult;
import com.android.billingclient.api.ConsumeParams;
import com.android.billingclient.api.PendingPurchasesParams;
import com.android.billingclient.api.ProductDetails;
import com.android.billingclient.api.Purchase;
import com.android.billingclient.api.PurchasesUpdatedListener;
import com.android.billingclient.api.QueryProductDetailsParams;
import com.android.billingclient.api.QueryPurchasesParams;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Zero-server Google Play Billing (9.x) consumable tip jar manager for Android.
 * - Lazily initialized on the first `getTipProducts` or `purchaseTip` call so sideload APK
 *   builds and app startup never touch Google Play Services.
 * - Strictly scoped to `dev.cmwang.minptt.tip.<suffix>` product IDs (max 16 per query).
 * - Deduplicates in-flight `consumeAsync` tokens so `onPurchasesUpdated` and `onResume`
 *   reconciliation never race on the same purchase token.
 */
final class PttNativeBillingManager implements PurchasesUpdatedListener {

    private static final String TIP_PRODUCT_PREFIX = "dev.cmwang.minptt.tip.";
    private static final int MAX_TIP_PRODUCT_IDS = 16;
    private static final long CONNECT_TIMEOUT_MS = 10_000L;

    private final PttNativePlugin plugin;
    private final Object lock = new Object();
    private final ScheduledExecutorService timeoutScheduler = Executors.newSingleThreadScheduledExecutor(r -> {
        Thread t = new Thread(r, "minptt-billing-timeout");
        t.setDaemon(true);
        return t;
    });

    @Nullable
    private BillingClient billingClient;
    private boolean connecting = false;
    private boolean destroyed = false;
    @Nullable
    private ScheduledFuture<?> connectTimeoutTask;
    private final List<ConnectCallback> pendingConnectCallbacks = new ArrayList<>();
    private final Map<String, ProductDetails> cachedProducts = new HashMap<>();
    private final Set<String> consumingTokens = new HashSet<>();

    @Nullable
    private PluginCall pendingPurchaseCall;
    @Nullable
    private String pendingPurchaseProductId;

    private interface ConnectCallback {
        void onResult(@Nullable BillingClient client);
    }

    PttNativeBillingManager(@NonNull PttNativePlugin plugin) {
        this.plugin = plugin;
    }

    static boolean isValidTipProductId(@Nullable String raw) {
        if (raw == null || !raw.startsWith(TIP_PRODUCT_PREFIX)) return false;
        int suffixLen = raw.length() - TIP_PRODUCT_PREFIX.length();
        if (suffixLen <= 0 || suffixLen > 40) return false;
        for (int i = TIP_PRODUCT_PREFIX.length(); i < raw.length(); i++) {
            char c = raw.charAt(i);
            boolean isLower = c >= 'a' && c <= 'z';
            boolean isDigit = c >= '0' && c <= '9';
            if (!isLower && !isDigit && c != '_') return false;
        }
        return true;
    }

    @Nullable
    private static List<String> parseRequestedProductIds(@NonNull PluginCall call) {
        JSArray rawArray = call.getArray("productIds");
        if (rawArray == null || rawArray.length() == 0 || rawArray.length() > MAX_TIP_PRODUCT_IDS) {
            return null;
        }
        Set<String> seen = new LinkedHashSet<>();
        for (int i = 0; i < rawArray.length(); i++) {
            Object item = rawArray.opt(i);
            if (!(item instanceof String)) return null;
            String id = (String) item;
            if (!isValidTipProductId(id)) return null;
            seen.add(id);
        }
        return seen.isEmpty() ? null : new ArrayList<>(seen);
    }

    private static boolean isTipOnlyPurchase(@NonNull Purchase purchase) {
        List<String> products = purchase.getProducts();
        if (products.isEmpty()) return false;
        for (String id : products) {
            if (!isValidTipProductId(id)) return false;
        }
        return true;
    }

    @Nullable
    private static ProductDetails.OneTimePurchaseOfferDetails resolveOffer(@NonNull ProductDetails details) {
        ProductDetails.OneTimePurchaseOfferDetails primary = details.getOneTimePurchaseOfferDetails();
        if (primary != null) return primary;
        List<ProductDetails.OneTimePurchaseOfferDetails> list = details.getOneTimePurchaseOfferDetailsList();
        if (list != null && !list.isEmpty()) {
            return list.get(0);
        }
        return null;
    }

    private static void resolveUnavailableProducts(@NonNull PluginCall call) {
        JSObject out = new JSObject();
        out.put("available", false);
        out.put("products", new JSArray());
        call.resolve(out);
    }

    private void withConnectedClient(@NonNull ConnectCallback callback) {
        BillingClient clientToStart = null;
        BillingClient readyClient = null;
        boolean failImmediately = false;

        synchronized (lock) {
            if (destroyed) {
                failImmediately = true;
            } else {
                if (billingClient == null) {
                    Context ctx = plugin.getContext();
                    if (ctx == null) {
                        failImmediately = true;
                    } else {
                        try {
                            billingClient = BillingClient.newBuilder(ctx.getApplicationContext())
                                .setListener(this)
                                .enablePendingPurchases(
                                    PendingPurchasesParams.newBuilder().enableOneTimeProducts().build()
                                )
                                .enableAutoServiceReconnection()
                                .build();
                        } catch (RuntimeException ex) {
                            failImmediately = true;
                        }
                    }
                }
                if (!failImmediately && billingClient != null) {
                    if (billingClient.isReady()) {
                        readyClient = billingClient;
                    } else {
                        pendingConnectCallbacks.add(callback);
                        if (!connecting) {
                            connecting = true;
                            clientToStart = billingClient;
                            cancelConnectTimeoutLocked();
                            connectTimeoutTask = timeoutScheduler.schedule(
                                () -> finishConnect(null),
                                CONNECT_TIMEOUT_MS,
                                TimeUnit.MILLISECONDS
                            );
                        }
                    }
                }
            }
        }

        if (failImmediately) {
            callback.onResult(null);
            return;
        }
        if (readyClient != null) {
            callback.onResult(readyClient);
            return;
        }
        if (clientToStart != null) {
            final BillingClient client = clientToStart;
            try {
                client.startConnection(new BillingClientStateListener() {
                    @Override
                    public void onBillingSetupFinished(@NonNull BillingResult billingResult) {
                        if (billingResult.getResponseCode() == BillingClient.BillingResponseCode.OK) {
                            finishConnect(client);
                        } else {
                            finishConnect(null);
                        }
                    }

                    @Override
                    public void onBillingServiceDisconnected() {
                        finishConnect(null);
                    }
                });
            } catch (RuntimeException ex) {
                finishConnect(null);
            }
        }
    }

    private void cancelConnectTimeoutLocked() {
        if (connectTimeoutTask != null) {
            connectTimeoutTask.cancel(false);
            connectTimeoutTask = null;
        }
    }

    private void finishConnect(@Nullable BillingClient connectedClient) {
        List<ConnectCallback> callbacks;
        synchronized (lock) {
            connecting = false;
            cancelConnectTimeoutLocked();
            if (pendingConnectCallbacks.isEmpty()) return;
            callbacks = new ArrayList<>(pendingConnectCallbacks);
            pendingConnectCallbacks.clear();
            if (destroyed) {
                connectedClient = null;
            }
        }
        for (ConnectCallback cb : callbacks) {
            cb.onResult(connectedClient);
        }
    }

    private boolean claimConsumeToken(@NonNull String token) {
        synchronized (lock) {
            return consumingTokens.add(token);
        }
    }

    private void releaseConsumeToken(@NonNull String token) {
        synchronized (lock) {
            consumingTokens.remove(token);
        }
    }

    private void consumeTipPurchase(
        @NonNull BillingClient client,
        @NonNull Purchase purchase,
        @Nullable PluginCall callToResolve,
        @Nullable String productIdForCall
    ) {
        final String token = purchase.getPurchaseToken();
        if (token.isEmpty()) {
            if (callToResolve != null) {
                callToResolve.reject("Missing purchase token", "CONSUME_FAILED");
            }
            return;
        }
        if (!claimConsumeToken(token)) {
            if (callToResolve != null) {
                callToResolve.reject("Purchase consumption already in progress", "PURCHASE_IN_PROGRESS");
            }
            return;
        }
        ConsumeParams params = ConsumeParams.newBuilder().setPurchaseToken(token).build();
        try {
            client.consumeAsync(params, (billingResult, outToken) -> {
                releaseConsumeToken(token);
                if (callToResolve == null) return;
                if (billingResult.getResponseCode() == BillingClient.BillingResponseCode.OK) {
                    JSObject out = new JSObject();
                    out.put("status", "purchased");
                    if (productIdForCall != null) {
                        out.put("productId", productIdForCall);
                    }
                    String orderId = purchase.getOrderId();
                    if (orderId != null && !orderId.isEmpty()) {
                        out.put("transactionId", orderId);
                    }
                    callToResolve.resolve(out);
                } else {
                    callToResolve.reject("Failed to finish tip purchase", "CONSUME_FAILED");
                }
            });
        } catch (RuntimeException ex) {
            releaseConsumeToken(token);
            if (callToResolve != null) {
                callToResolve.reject("Failed to finish tip purchase", "CONSUME_FAILED");
            }
        }
    }

    private void reconcileUnconsumedTipPurchases(@NonNull BillingClient client) {
        QueryPurchasesParams params = QueryPurchasesParams.newBuilder()
            .setProductType(BillingClient.ProductType.INAPP)
            .build();
        try {
            client.queryPurchasesAsync(params, (billingResult, purchases) -> {
                if (billingResult.getResponseCode() != BillingClient.BillingResponseCode.OK) return;
                for (Purchase purchase : purchases) {
                    if (purchase.getPurchaseState() == Purchase.PurchaseState.PURCHASED && isTipOnlyPurchase(purchase)) {
                        consumeTipPurchase(client, purchase, null, null);
                    }
                }
            });
        } catch (RuntimeException ignored) {
            // Best-effort reconciliation; ignore on unavailable devices.
        }
    }

    void onResume() {
        BillingClient existing;
        synchronized (lock) {
            if (destroyed || billingClient == null || !billingClient.isReady()) return;
            existing = billingClient;
        }
        reconcileUnconsumedTipPurchases(existing);
    }

    void getTipProducts(@NonNull PluginCall call) {
        List<String> requestedIds = parseRequestedProductIds(call);
        if (requestedIds == null) {
            call.reject("Invalid tip productIds", "INVALID_ARGUMENT");
            return;
        }

        final AtomicBoolean settled = new AtomicBoolean(false);
        withConnectedClient(client -> {
            if (client == null) {
                if (settled.compareAndSet(false, true)) {
                    resolveUnavailableProducts(call);
                }
                return;
            }
            reconcileUnconsumedTipPurchases(client);

            List<QueryProductDetailsParams.Product> productParams = new ArrayList<>(requestedIds.size());
            for (String id : requestedIds) {
                productParams.add(
                    QueryProductDetailsParams.Product.newBuilder()
                        .setProductId(id)
                        .setProductType(BillingClient.ProductType.INAPP)
                        .build()
                );
            }
            QueryProductDetailsParams params = QueryProductDetailsParams.newBuilder()
                .setProductList(productParams)
                .build();
            try {
                client.queryProductDetailsAsync(params, (billingResult, queryResult) -> {
                    if (!settled.compareAndSet(false, true)) return;
                    if (billingResult.getResponseCode() != BillingClient.BillingResponseCode.OK) {
                        resolveUnavailableProducts(call);
                        return;
                    }
                    List<ProductDetails> fetched = queryResult.getProductDetailsList();
                    Map<String, ProductDetails> byId = new HashMap<>();
                    for (ProductDetails details : fetched) {
                        if (isValidTipProductId(details.getProductId()) && resolveOffer(details) != null) {
                            byId.put(details.getProductId(), details);
                        }
                    }
                    synchronized (lock) {
                        cachedProducts.putAll(byId);
                    }
                    JSArray ordered = new JSArray();
                    for (String id : requestedIds) {
                        ProductDetails details = byId.get(id);
                        if (details == null) continue;
                        ProductDetails.OneTimePurchaseOfferDetails offer = resolveOffer(details);
                        if (offer == null) continue;
                        JSObject item = new JSObject();
                        item.put("id", details.getProductId());
                        item.put("title", details.getName());
                        item.put("description", details.getDescription());
                        item.put("displayPrice", offer.getFormattedPrice());
                        item.put("priceMicros", offer.getPriceAmountMicros());
                        item.put("currencyCode", offer.getPriceCurrencyCode());
                        ordered.put(item);
                    }
                    JSObject out = new JSObject();
                    out.put("available", true);
                    out.put("products", ordered);
                    call.resolve(out);
                });
            } catch (RuntimeException ex) {
                if (settled.compareAndSet(false, true)) {
                    resolveUnavailableProducts(call);
                }
            }
        });
    }

    @Nullable
    private PluginCall takePendingPurchaseCall(@Nullable String[] outProductId) {
        synchronized (lock) {
            PluginCall call = pendingPurchaseCall;
            if (outProductId != null && outProductId.length > 0) {
                outProductId[0] = pendingPurchaseProductId;
            }
            pendingPurchaseCall = null;
            pendingPurchaseProductId = null;
            return call;
        }
    }

    void purchaseTip(@NonNull PluginCall call) {
        String productId = call.getString("productId");
        if (!isValidTipProductId(productId) || productId == null) {
            call.reject("Invalid tip productId", "INVALID_ARGUMENT");
            return;
        }
        Activity activity = plugin.getActivity();
        if (activity == null || activity.isFinishing() || activity.isDestroyed()) {
            call.reject("Billing UI unavailable", "BILLING_UNAVAILABLE");
            return;
        }

        ProductDetails cached;
        synchronized (lock) {
            if (destroyed) {
                call.reject("Billing unavailable", "BILLING_UNAVAILABLE");
                return;
            }
            if (pendingPurchaseCall != null) {
                call.reject("Another purchase is already in progress", "PURCHASE_IN_PROGRESS");
                return;
            }
            pendingPurchaseCall = call;
            pendingPurchaseProductId = productId;
            cached = cachedProducts.get(productId);
        }

        withConnectedClient(client -> {
            if (client == null) {
                PluginCall active = takePendingPurchaseCall(null);
                if (active != null) {
                    active.reject("Google Play Billing is unavailable", "BILLING_UNAVAILABLE");
                }
                return;
            }
            if (cached != null) {
                launchPurchaseOnUiThread(client, productId, cached);
                return;
            }
            QueryProductDetailsParams.Product single = QueryProductDetailsParams.Product.newBuilder()
                .setProductId(productId)
                .setProductType(BillingClient.ProductType.INAPP)
                .build();
            QueryProductDetailsParams params = QueryProductDetailsParams.newBuilder()
                .setProductList(Collections.singletonList(single))
                .build();
            try {
                client.queryProductDetailsAsync(params, (billingResult, queryResult) -> {
                    if (billingResult.getResponseCode() != BillingClient.BillingResponseCode.OK) {
                        PluginCall active = takePendingPurchaseCall(null);
                        if (active != null) {
                            active.reject("Google Play Billing is unavailable", "BILLING_UNAVAILABLE");
                        }
                        return;
                    }
                    ProductDetails found = null;
                    for (ProductDetails details : queryResult.getProductDetailsList()) {
                        if (productId.equals(details.getProductId()) && resolveOffer(details) != null) {
                            found = details;
                            break;
                        }
                    }
                    if (found == null) {
                        PluginCall active = takePendingPurchaseCall(null);
                        if (active != null) {
                            active.reject("Tip product not found", "PRODUCT_NOT_FOUND");
                        }
                        return;
                    }
                    synchronized (lock) {
                        cachedProducts.put(productId, found);
                    }
                    launchPurchaseOnUiThread(client, productId, found);
                });
            } catch (RuntimeException ex) {
                PluginCall active = takePendingPurchaseCall(null);
                if (active != null) {
                    active.reject("Failed to query tip product", "PURCHASE_FAILED");
                }
            }
        });
    }

    private void launchPurchaseOnUiThread(
        @NonNull BillingClient client,
        @NonNull String productId,
        @NonNull ProductDetails details
    ) {
        Activity activity = plugin.getActivity();
        if (activity == null || activity.isFinishing() || activity.isDestroyed()) {
            PluginCall active = takePendingPurchaseCall(null);
            if (active != null) {
                active.reject("Billing UI unavailable", "BILLING_UNAVAILABLE");
            }
            return;
        }
        ProductDetails.OneTimePurchaseOfferDetails offer = resolveOffer(details);
        if (offer == null) {
            PluginCall active = takePendingPurchaseCall(null);
            if (active != null) {
                active.reject("Tip product offer unavailable", "PRODUCT_NOT_FOUND");
            }
            return;
        }
        BillingFlowParams.ProductDetailsParams.Builder itemBuilder =
            BillingFlowParams.ProductDetailsParams.newBuilder().setProductDetails(details);
        String offerToken = offer.getOfferToken();
        if (offerToken != null && !offerToken.isEmpty()) {
            itemBuilder.setOfferToken(offerToken);
        }
        BillingFlowParams flowParams = BillingFlowParams.newBuilder()
            .setProductDetailsParamsList(Collections.singletonList(itemBuilder.build()))
            .build();

        activity.runOnUiThread(() -> {
            if (activity.isFinishing() || activity.isDestroyed()) {
                PluginCall active = takePendingPurchaseCall(null);
                if (active != null) {
                    active.reject("Billing UI unavailable", "BILLING_UNAVAILABLE");
                }
                return;
            }
            BillingResult result;
            try {
                result = client.launchBillingFlow(activity, flowParams);
            } catch (RuntimeException ex) {
                PluginCall active = takePendingPurchaseCall(null);
                if (active != null) {
                    active.reject("Failed to launch billing flow", "PURCHASE_FAILED");
                }
                return;
            }
            int code = result.getResponseCode();
            if (code == BillingClient.BillingResponseCode.OK) {
                return;
            }
            PluginCall active = takePendingPurchaseCall(null);
            if (code == BillingClient.BillingResponseCode.ITEM_ALREADY_OWNED) {
                reconcileUnconsumedTipPurchases(client);
                if (active != null) {
                    active.reject("Previous tip is still being finalized", "ITEM_ALREADY_OWNED");
                }
            } else if (code == BillingClient.BillingResponseCode.USER_CANCELED) {
                if (active != null) {
                    JSObject out = new JSObject();
                    out.put("status", "cancelled");
                    out.put("productId", productId);
                    active.resolve(out);
                }
            } else if (code == BillingClient.BillingResponseCode.BILLING_UNAVAILABLE
                || code == BillingClient.BillingResponseCode.SERVICE_UNAVAILABLE
                || code == BillingClient.BillingResponseCode.FEATURE_NOT_SUPPORTED) {
                if (active != null) {
                    active.reject("Google Play Billing is unavailable", "BILLING_UNAVAILABLE");
                }
            } else if (code == BillingClient.BillingResponseCode.ITEM_UNAVAILABLE) {
                if (active != null) {
                    active.reject("Tip product not found", "PRODUCT_NOT_FOUND");
                }
            } else if (active != null) {
                active.reject("Purchase failed", "PURCHASE_FAILED");
            }
        });
    }

    @Override
    public void onPurchasesUpdated(@NonNull BillingResult billingResult, @Nullable List<Purchase> purchases) {
        String[] productIdHolder = new String[1];
        PluginCall active = takePendingPurchaseCall(productIdHolder);
        String activeProductId = productIdHolder[0];
        BillingClient client;
        synchronized (lock) {
            client = billingClient;
        }

        int code = billingResult.getResponseCode();
        if (code == BillingClient.BillingResponseCode.OK && purchases != null) {
            boolean handledActive = false;
            for (Purchase purchase : purchases) {
                if (!isTipOnlyPurchase(purchase)) continue;
                boolean matchesActive = active != null
                    && !handledActive
                    && activeProductId != null
                    && purchase.getProducts().contains(activeProductId);
                if (purchase.getPurchaseState() == Purchase.PurchaseState.PURCHASED) {
                    if (client != null) {
                        consumeTipPurchase(
                            client,
                            purchase,
                            matchesActive ? active : null,
                            matchesActive ? activeProductId : null
                        );
                        if (matchesActive) handledActive = true;
                    } else if (matchesActive) {
                        active.reject("Billing client unavailable", "CONSUME_FAILED");
                        handledActive = true;
                    }
                } else if (purchase.getPurchaseState() == Purchase.PurchaseState.PENDING && matchesActive) {
                    JSObject out = new JSObject();
                    out.put("status", "pending");
                    out.put("productId", activeProductId);
                    active.resolve(out);
                    handledActive = true;
                }
            }
            if (active != null && !handledActive) {
                active.reject("Purchase update did not contain expected product", "PURCHASE_FAILED");
            }
            return;
        }

        if (active == null) return;
        if (code == BillingClient.BillingResponseCode.USER_CANCELED) {
            JSObject out = new JSObject();
            out.put("status", "cancelled");
            if (activeProductId != null) out.put("productId", activeProductId);
            active.resolve(out);
        } else if (code == BillingClient.BillingResponseCode.ITEM_ALREADY_OWNED) {
            if (client != null) reconcileUnconsumedTipPurchases(client);
            active.reject("Previous tip is still being finalized", "ITEM_ALREADY_OWNED");
        } else if (code == BillingClient.BillingResponseCode.NETWORK_ERROR
            || code == BillingClient.BillingResponseCode.SERVICE_TIMEOUT
            || code == BillingClient.BillingResponseCode.SERVICE_DISCONNECTED) {
            active.reject("Network error during purchase", "NETWORK_ERROR");
        } else if (code == BillingClient.BillingResponseCode.BILLING_UNAVAILABLE
            || code == BillingClient.BillingResponseCode.SERVICE_UNAVAILABLE) {
            active.reject("Google Play Billing is unavailable", "BILLING_UNAVAILABLE");
        } else {
            active.reject("Purchase failed", "PURCHASE_FAILED");
        }
    }

    void destroy() {
        BillingClient clientToClose;
        PluginCall active;
        List<ConnectCallback> callbacks;
        synchronized (lock) {
            destroyed = true;
            connecting = false;
            cancelConnectTimeoutLocked();
            callbacks = new ArrayList<>(pendingConnectCallbacks);
            pendingConnectCallbacks.clear();
            active = pendingPurchaseCall;
            pendingPurchaseCall = null;
            pendingPurchaseProductId = null;
            clientToClose = billingClient;
            billingClient = null;
            cachedProducts.clear();
            consumingTokens.clear();
        }
        timeoutScheduler.shutdownNow();
        for (ConnectCallback cb : callbacks) {
            cb.onResult(null);
        }
        if (active != null) {
            active.reject("Purchase cancelled", "REQUEST_CANCELLED");
        }
        if (clientToClose != null) {
            try {
                clientToClose.endConnection();
            } catch (RuntimeException ignored) {
                // Ignore teardown failures on destroyed host.
            }
        }
    }
}
