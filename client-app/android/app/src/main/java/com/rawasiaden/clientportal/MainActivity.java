package com.rawasiaden.clientportal;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(ProjectFiles.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
    }
}

