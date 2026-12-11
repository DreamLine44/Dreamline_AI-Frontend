package com.dreamline.ai;

import android.content.Context;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "NativeSensors")
public class NativeSensorsPlugin extends Plugin implements SensorEventListener {
    private SensorManager sensorManager;
    private Sensor accelerometer;
    private Sensor linearAcceleration;
    private Sensor gyroscope;
    private Sensor rotationVector;
    private float[] acceleration = null;
    private float[] gravity = null;
    private float[] rotation = null;
    private float[] orientation = null;
    private long accelerationCapturedAt = 0;
    private long gravityCapturedAt = 0;
    private long orientationCapturedAt = 0;
    private boolean running = false;
    private int intervalMs = 500;
    private long lastNotifyAt = 0;

    @Override
    public void load() {
        sensorManager = (SensorManager) getContext().getSystemService(Context.SENSOR_SERVICE);
        if (sensorManager != null) {
            accelerometer = sensorManager.getDefaultSensor(Sensor.TYPE_ACCELEROMETER);
            linearAcceleration = sensorManager.getDefaultSensor(Sensor.TYPE_LINEAR_ACCELERATION);
            gyroscope = sensorManager.getDefaultSensor(Sensor.TYPE_GYROSCOPE);
            rotationVector = sensorManager.getDefaultSensor(Sensor.TYPE_ROTATION_VECTOR);
        }
    }

    @PluginMethod
    public void start(PluginCall call) {
        if (sensorManager == null || (accelerometer == null && linearAcceleration == null)) {
            call.reject("This Android device does not expose a native accelerometer.");
            return;
        }
        Integer interval = call.getInt("intervalMs");
        intervalMs = interval == null ? 500 : Math.max(100, interval);
        if (!running) {
            acceleration = null;
            gravity = null;
            rotation = null;
            orientation = null;
            accelerationCapturedAt = 0;
            gravityCapturedAt = 0;
            orientationCapturedAt = 0;
            lastNotifyAt = 0;
            running = true;
            if (accelerometer != null) sensorManager.registerListener(this, accelerometer, sensorRate());
            if (linearAcceleration != null) sensorManager.registerListener(this, linearAcceleration, sensorRate());
            if (gyroscope != null) sensorManager.registerListener(this, gyroscope, sensorRate());
            if (rotationVector != null) sensorManager.registerListener(this, rotationVector, sensorRate());
        }
        JSObject result = new JSObject();
        result.put("started", true);
        call.resolve(result);
    }

    @PluginMethod
    public void stop(PluginCall call) {
        running = false;
        if (sensorManager != null) sensorManager.unregisterListener(this);
        JSObject result = new JSObject();
        result.put("stopped", true);
        call.resolve(result);
    }

    @PluginMethod
    public void getSample(PluginCall call) {
        call.resolve(sample());
    }

    private int sensorRate() {
        if (intervalMs <= 100) return SensorManager.SENSOR_DELAY_GAME;
        if (intervalMs <= 500) return SensorManager.SENSOR_DELAY_UI;
        return SensorManager.SENSOR_DELAY_NORMAL;
    }

    @Override
    public void onSensorChanged(SensorEvent event) {
        if (!running) return;
        long now = System.currentTimeMillis();
        if (event.sensor.getType() == Sensor.TYPE_LINEAR_ACCELERATION) {
            acceleration = event.values.clone();
            accelerationCapturedAt = now;
        } else if (event.sensor.getType() == Sensor.TYPE_ACCELEROMETER) {
            gravity = event.values.clone();
            gravityCapturedAt = now;
            if (linearAcceleration == null) {
                acceleration = event.values.clone();
                accelerationCapturedAt = now;
            }
        } else if (event.sensor.getType() == Sensor.TYPE_GYROSCOPE) {
            rotation = event.values.clone();
        } else if (event.sensor.getType() == Sensor.TYPE_ROTATION_VECTOR) {
            float[] rotationMatrix = new float[9];
            SensorManager.getRotationMatrixFromVector(rotationMatrix, event.values);
            orientation = new float[3];
            SensorManager.getOrientation(rotationMatrix, orientation);
            orientationCapturedAt = now;
        }
        if (now - lastNotifyAt < intervalMs) return;
        lastNotifyAt = now;
        notifyListeners("sample", sample());
    }

    private JSObject sample() {
        JSObject sample = new JSObject();
        long now = System.currentTimeMillis();
        sample.put("capturedAt", java.time.Instant.ofEpochMilli(now).toString());
        boolean accelerationFresh = acceleration != null && now - accelerationCapturedAt <= 4000;
        boolean gravityFresh = gravity != null && now - gravityCapturedAt <= 4000;
        boolean orientationFresh = orientation != null && now - orientationCapturedAt <= 4000;
        sample.put("accelerationX", accelerationFresh ? acceleration[0] : null);
        sample.put("accelerationY", accelerationFresh ? acceleration[1] : null);
        sample.put("accelerationZ", accelerationFresh ? acceleration[2] : null);
        sample.put("rotationX", rotation == null ? null : rotation[0]);
        sample.put("rotationY", rotation == null ? null : rotation[1]);
        sample.put("rotationZ", rotation == null ? null : rotation[2]);
        Float heading = null;
        if (orientationFresh) {
            heading = (float) Math.toDegrees(orientation[0]);
            heading = (heading + 360.0f) % 360.0f;
        }
        sample.put("headingDegrees", heading);
        String orientationName = "unknown";
        if (gravityFresh) {
            float x = gravity[0];
            float y = gravity[1];
            float z = gravity[2];
            double tilt = Math.toDegrees(Math.atan2(Math.sqrt(x * x + y * y), z));
            if (tilt <= 20) orientationName = "flat";
            else if (Math.abs(y) >= 7 && Math.abs(x) <= 4) orientationName = "upright";
            else orientationName = "tilted";
        }
        sample.put("orientation", orientationName);
        return sample;
    }

    @Override
    public void onAccuracyChanged(Sensor sensor, int accuracy) {
    }
}
