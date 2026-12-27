package com.emopulse.app;

import android.content.ContentValues;
import android.net.Uri;
import android.os.Environment;
import android.provider.MediaStore;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

/** 安卓端最小原生能力：把导出的 CSV / JSON 文本保存到设备「下载/EmoPulse」。 */
@CapacitorPlugin(name = "EmoPulseNative")
public class EmoPulseNativePlugin extends Plugin {
    @PluginMethod
    public void saveTextFile(PluginCall call) {
        String filename = call.getString("filename", "emopulse.txt");
        String content = call.getString("content", "");
        String mime = call.getString("mime", "text/plain");
        if (filename.contains("/") || filename.contains("\\") || filename.contains("..")) {
            call.reject("文件名不合法");
            return;
        }
        try {
            byte[] bytes = content.getBytes(StandardCharsets.UTF_8);
            String savedPath;
            Uri uri = null;
            if (android.os.Build.VERSION.SDK_INT >= 29) {
                ContentValues values = new ContentValues();
                values.put(MediaStore.MediaColumns.DISPLAY_NAME, filename);
                values.put(MediaStore.MediaColumns.MIME_TYPE, mime);
                values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/EmoPulse");
                uri = getContext().getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                if (uri == null) throw new IllegalStateException("无法创建下载文件");
                try (OutputStream os = getContext().getContentResolver().openOutputStream(uri)) {
                    if (os == null) throw new IllegalStateException("无法写入下载文件");
                    os.write(bytes);
                    os.flush();
                }
                savedPath = "下载/EmoPulse/" + filename;
            } else {
                File dir = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "EmoPulse");
                if (!dir.exists() && !dir.mkdirs()) throw new IllegalStateException("无法创建下载目录");
                File out = new File(dir, filename);
                try (FileOutputStream fos = new FileOutputStream(out)) {
                    fos.write(bytes);
                    fos.flush();
                }
                savedPath = out.getAbsolutePath();
            }
            JSObject ret = new JSObject();
            ret.put("filename", filename);
            ret.put("location", savedPath);
            if (uri != null) ret.put("uri", uri.toString());
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("保存失败：" + (e.getMessage() == null ? e.toString() : e.getMessage()));
        }
    }
}
