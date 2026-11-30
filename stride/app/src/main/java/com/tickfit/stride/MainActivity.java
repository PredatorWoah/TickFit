package com.tickfit.stride;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

public final class MainActivity extends Activity {
    private WebView view;
    private String pendingExport;
    private SharedPreferences prefs;
    private static final int IMPORT = 1, EXPORT = 2;
    private static final int LIMIT = 16 * 1024 * 1024;
    private static final String TICKFIT_PKG = "io.github.predatorwoah.tickfit";

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        prefs = getSharedPreferences("stride_prefs", MODE_PRIVATE);
        if (saved != null) pendingExport = saved.getString("pending");
        getWindow().setStatusBarColor(Color.rgb(10, 14, 24));
        getWindow().setNavigationBarColor(Color.rgb(10, 14, 24));
        view = new WebView(this);
        view.setBackgroundColor(Color.rgb(10, 14, 24));
        view.setOverScrollMode(View.OVER_SCROLL_NEVER);
        view.getSettings().setJavaScriptEnabled(true);
        view.getSettings().setDomStorageEnabled(true);
        view.getSettings().setAllowFileAccess(false);
        view.getSettings().setAllowContentAccess(false);
        view.setWebChromeClient(new android.webkit.WebChromeClient());
        view.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView page, android.webkit.WebResourceRequest request) {
                return true;
            }
        });
        view.addJavascriptInterface(new Files(), "StrideFiles");
        setContentView(view);
        view.loadUrl("file:///android_asset/index.html");
    }

    /** Back steps back inside Stride (editor or chat to Today, other tabs to Today) and leaves only from Today. */
    @Override public void onBackPressed() {
        if (view == null) { super.onBackPressed(); return; }
        view.evaluateJavascript("window.strideBack ? window.strideBack() : false", handled -> {
            if (!"true".equals(handled)) finish();
        });
    }

    @Override protected void onSaveInstanceState(Bundle state) {
        super.onSaveInstanceState(state);
        state.putString("pending", pendingExport);
    }

    private static String readAll(InputStream stream, int maxBytes) throws java.io.IOException {
        if (stream == null) return "";
        ByteArrayOutputStream data = new ByteArrayOutputStream();
        byte[] bytes = new byte[4096];
        for (int n; (n = stream.read(bytes)) != -1;) {
            if (data.size() + n > maxBytes) throw new java.io.IOException("Response too large");
            data.write(bytes, 0, n);
        }
        return new String(data.toByteArray(), StandardCharsets.UTF_8);
    }

    private static String parseApiError(int status, String body) {
        try {
            JSONObject obj = new JSONObject(body);
            JSONObject err = obj.optJSONObject("error");
            if (err != null && err.has("message")) {
                String msg = err.optString("message", "").trim();
                if (!msg.isEmpty()) return "Gemini (" + status + "): " + msg;
            }
        } catch (Exception ignored) {}
        return "Gemini returned HTTP " + status + (status == 404 ? ". Fetch and pick a model in Setup." : status == 400 || status == 403 ? ". Check your API key in Setup." : ". Your plan is still available.");
    }

    public final class Files {
        /** Persistent native key-value store (SharedPreferences) so API key, model & settings survive WebView restarts. */
        @JavascriptInterface public String getPref(String k) {
            if (k == null || k.isEmpty() || prefs == null) return "";
            return prefs.getString(k, "");
        }

        @JavascriptInterface public void setPref(String k, String v) {
            if (k == null || k.isEmpty() || prefs == null) return;
            SharedPreferences.Editor ed = prefs.edit();
            if (v == null || v.isEmpty()) ed.remove(k);
            else ed.putString(k, v);
            ed.commit();
        }

        /** Match Android system bars to the active Stride look (Arena dark, Stride dark, or Bento light). */
        @JavascriptInterface public void setBars(String hex, boolean light) {
            runOnUiThread(() -> {
                try {
                    int color = Color.parseColor(hex);
                    getWindow().setStatusBarColor(color);
                    getWindow().setNavigationBarColor(color);
                    if (view != null) view.setBackgroundColor(color);
                    if (Build.VERSION.SDK_INT >= 23) {
                        View decor = getWindow().getDecorView();
                        int flags = decor.getSystemUiVisibility();
                        if (light) flags |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
                        else flags &= ~View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
                        decor.setSystemUiVisibility(flags);
                    }
                } catch (Exception ignored) {}
            });
        }

        /** Check whether TickFit is installed on this phone. */
        @JavascriptInterface public boolean hasTickFit() {
            try {
                return getPackageManager().getLaunchIntentForPackage(TICKFIT_PKG) != null;
            } catch (Exception e) {
                return false;
            }
        }

        /** Copy Stride workout JSON to clipboard and launch TickFit directly with the payload. */
        @JavascriptInterface public boolean sendToTickFit(String json) {
            try {
                ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
                if (cm != null) cm.setPrimaryClip(ClipData.newPlainText("Stride workout", json));
                Intent launch = getPackageManager().getLaunchIntentForPackage(TICKFIT_PKG);
                if (launch == null) return false;
                launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
                launch.putExtra("stride_json", json);
                runOnUiThread(() -> startActivity(launch));
                return true;
            } catch (Exception e) {
                return false;
            }
        }

        /** Open TickFit directly if installed. */
        @JavascriptInterface public boolean openTickFit() {
            try {
                Intent launch = getPackageManager().getLaunchIntentForPackage(TICKFIT_PKG);
                if (launch == null) return false;
                launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                runOnUiThread(() -> startActivity(launch));
                return true;
            } catch (Exception e) {
                return false;
            }
        }

        @JavascriptInterface public void openVideo(String url) {
            android.net.Uri uri = android.net.Uri.parse(url);
            String host = uri.getHost();
            if (!"https".equals(uri.getScheme()) || !java.util.Arrays.asList(
                "youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be").contains(host)) return;
            runOnUiThread(() -> {
                try { startActivity(new Intent(Intent.ACTION_VIEW, uri)); }
                catch (android.content.ActivityNotFoundException error) {
                    notifyPage("showNotice", "No app is available to open YouTube.");
                }
            });
        }

        /** Fetch the list of Gemini models available to this API key. */
        @JavascriptInterface public void listModels(String key) {
            final String cleanKey = key == null ? "" : key.trim();
            new Thread(() -> {
                javax.net.ssl.HttpsURLConnection connection = null;
                try {
                    java.net.URL url = new java.net.URL("https://generativelanguage.googleapis.com/v1beta/models?pageSize=200");
                    connection = (javax.net.ssl.HttpsURLConnection) url.openConnection();
                    connection.setInstanceFollowRedirects(false);
                    connection.setRequestMethod("GET");
                    connection.setConnectTimeout(15000);
                    connection.setReadTimeout(25000);
                    connection.setRequestProperty("Accept", "application/json");
                    connection.setRequestProperty("x-goog-api-key", cleanKey);
                    int status = connection.getResponseCode();
                    if (status != 200) {
                        String errBody = "";
                        try (InputStream es = connection.getErrorStream()) { errBody = readAll(es, 65536); } catch (Exception ignored) {}
                        final String message = parseApiError(status, errBody);
                        runOnUiThread(() -> notifyPage("geminiModelsResult", message));
                        return;
                    }
                    try (InputStream stream = connection.getInputStream()) {
                        final String result = readAll(stream, 2 * 1024 * 1024);
                        runOnUiThread(() -> notifyPage("geminiModelsResult", result));
                    }
                } catch (java.io.IOException error) {
                    runOnUiThread(() -> notifyPage("geminiModelsResult", "Could not reach Gemini to fetch models. Check your connection."));
                } finally {
                    if (connection != null) connection.disconnect();
                }
            }, "gemini-models").start();
        }

        @JavascriptInterface public void explain(String key, String model, String request) {
            final String cleanKey = key == null ? "" : key.trim();
            String raw = model == null ? "" : model.trim().replaceFirst("^models/", "");
            final String name = raw.matches("[a-zA-Z0-9][a-zA-Z0-9._-]{1,80}") ? raw : "gemini-flash-latest";
            new Thread(() -> {
                javax.net.ssl.HttpsURLConnection connection = null;
                try {
                    java.net.URL url = new java.net.URL(
                        "https://generativelanguage.googleapis.com/v1beta/models/" + name + ":generateContent");
                    connection = (javax.net.ssl.HttpsURLConnection) url.openConnection();
                    connection.setInstanceFollowRedirects(false);
                    connection.setRequestMethod("POST");
                    connection.setConnectTimeout(15000);
                    connection.setReadTimeout(60000);
                    connection.setRequestProperty("x-goog-api-key", cleanKey);
                    connection.setRequestProperty("Content-Type", "application/json");
                    connection.setDoOutput(true);
                    try (OutputStream stream = connection.getOutputStream()) {
                        stream.write(request.getBytes(StandardCharsets.UTF_8));
                    }
                    int status = connection.getResponseCode();
                    if (status != 200) {
                        String errBody = "";
                        try (InputStream es = connection.getErrorStream()) { errBody = readAll(es, 65536); } catch (Exception ignored) {}
                        final String message = parseApiError(status, errBody);
                        runOnUiThread(() -> notifyPage("geminiResult", message));
                        return;
                    }
                    try (InputStream stream = connection.getInputStream()) {
                        final String result = readAll(stream, 1048576);
                        runOnUiThread(() -> notifyPage("geminiResult", result));
                    }
                } catch (java.io.IOException error) {
                    runOnUiThread(() -> notifyPage("geminiResult", "Could not reach Gemini. Your plan is still available."));
                } finally {
                    if (connection != null) connection.disconnect();
                }
            }, "gemini-request").start();
        }

        @JavascriptInterface public void open() {
            runOnUiThread(() -> {
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("*/*");
                startActivityForResult(intent, IMPORT);
            });
        }

        @JavascriptInterface public void save(String name, String json) {
            runOnUiThread(() -> {
                pendingExport = json;
                Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("application/json");
                intent.putExtra(Intent.EXTRA_TITLE, name);
                startActivityForResult(intent, EXPORT);
            });
        }
    }

    private void notifyPage(String function, String text) {
        if (view != null) view.evaluateJavascript("window." + function + "(" + JSONObject.quote(text) + ")", null);
    }

    @Override protected void onActivityResult(int code, int result, Intent intent) {
        super.onActivityResult(code, result, intent);
        try {
            if (result != RESULT_OK || intent == null || intent.getData() == null) return;
            if (code == IMPORT) {
                try (InputStream stream = getContentResolver().openInputStream(intent.getData())) {
                    if (stream == null) throw new java.io.IOException();
                    ByteArrayOutputStream data = new ByteArrayOutputStream();
                    byte[] chunk = new byte[8192];
                    for (int length; (length = stream.read(chunk)) != -1;) {
                        if (data.size() + length > LIMIT) {
                            notifyPage("showNotice", "Use a TickFit backup under 16 MB.");
                            return;
                        }
                        data.write(chunk, 0, length);
                    }
                    notifyPage("receiveBackup", new String(data.toByteArray(), StandardCharsets.UTF_8));
                }
            } else if (code == EXPORT && pendingExport != null) {
                try (OutputStream stream = getContentResolver().openOutputStream(intent.getData(), "wt")) {
                    if (stream == null) throw new java.io.IOException();
                    stream.write(pendingExport.getBytes(StandardCharsets.UTF_8));
                }
                notifyPage("showNotice", "Workout JSON saved.");
            }
        } catch (java.io.IOException | SecurityException error) {
            notifyPage("showNotice", "Android could not open or save that file.");
        } finally {
            if (code == EXPORT) pendingExport = null;
        }
    }
}
