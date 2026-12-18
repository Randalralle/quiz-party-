package de.quizparty.app;

import android.content.ComponentName;
import android.content.pm.PackageManager;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Wechselt das App-Symbol auf dem Startbildschirm.
 * Im Manifest gibt es je Symbol einen Starteintrag (activity-alias), von denen immer genau einer aktiv ist.
 */
@CapacitorPlugin(name = "AppIcon")
public class AppIconPlugin extends Plugin {

    private static final String[] NAMES = { "stack", "tile", "grid" };

    private ComponentName alias(String name) {
        String cls = "de.quizparty.app.Icon" + Character.toUpperCase(name.charAt(0)) + name.substring(1);
        return new ComponentName(getContext().getPackageName(), cls);
    }

    @PluginMethod
    public void set(PluginCall call) {
        String want = call.getString("name", "stack");
        boolean ok = false;
        for (String n : NAMES) if (n.equals(want)) ok = true;
        if (!ok) { call.reject("unknown icon"); return; }
        PackageManager pm = getContext().getPackageManager();
        try {
            // erst das neue einschalten, dann die anderen aus - so gibt es nie keinen Starteintrag
            pm.setComponentEnabledSetting(alias(want), PackageManager.COMPONENT_ENABLED_STATE_ENABLED, PackageManager.DONT_KILL_APP);
            for (String n : NAMES) {
                if (!n.equals(want)) pm.setComponentEnabledSetting(alias(n), PackageManager.COMPONENT_ENABLED_STATE_DISABLED, PackageManager.DONT_KILL_APP);
            }
        } catch (Exception e) {
            call.reject("icon change failed: " + e.getMessage());
            return;
        }
        JSObject r = new JSObject();
        r.put("name", want);
        call.resolve(r);
    }
}
