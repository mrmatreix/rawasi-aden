package com.rawasiaden.clientportal;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.util.Base64;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.OutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;

@CapacitorPlugin(name = "ProjectFiles")
public class ProjectFiles extends Plugin {
    @PluginMethod
    public void save(PluginCall call) {
        // Capacitor serializes call options into Android's size-limited activity state.
        String data = call.getString("data", "");
        call.getData().remove("data");
        if (data.isEmpty()) {
            call.reject("الملف فارغ");
            return;
        }
        File pending = null;
        try {
            pending = File.createTempFile("rawasi-", ".part", getContext().getCacheDir());
            try (FileOutputStream tmp = new FileOutputStream(pending)) {
                tmp.write(Base64.decode(data, Base64.DEFAULT));
            }
            call.getData().put("pendingFile", pending.getName());
        } catch (Exception ex) {
            if (pending != null) pending.delete();
            call.reject("تعذر تجهيز الملف للحفظ", ex);
            return;
        }
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType(call.getString("type", "application/octet-stream"));
        intent.putExtra(Intent.EXTRA_TITLE, call.getString("name", "document.pdf"));
        startActivityForResult(call, intent, "selected");
    }

    @ActivityCallback
    private void selected(PluginCall call, ActivityResult result) {
        if (call == null) return;
        String name = call.getString("pendingFile", "");
        if (!name.matches("rawasi-[0-9]+[.]part")) {
            call.reject("انتهت صلاحية عملية الحفظ");
            return;
        }
        File pending = new File(getContext().getCacheDir(), name);
        Intent intent = result.getData();
        Uri uri = intent == null ? null : intent.getData();
        if (result.getResultCode() != Activity.RESULT_OK || uri == null) {
            pending.delete();
            call.reject("أُلغي حفظ الملف");
            return;
        }
        getBridge().execute(() -> {
            try (FileInputStream in = new FileInputStream(pending);
                 OutputStream out = getContext().getContentResolver().openOutputStream(uri, "wt")) {
                if (out == null) throw new java.io.IOException();
                byte[] buffer = new byte[32768];
                int size;
                while ((size = in.read(buffer)) != -1) out.write(buffer, 0, size);
            } catch (Exception ex) {
                call.reject("تعذر حفظ الملف في المجلد المختار", ex);
                return;
            } finally {
                pending.delete();
            }
            call.resolve();
        });
    }
}
