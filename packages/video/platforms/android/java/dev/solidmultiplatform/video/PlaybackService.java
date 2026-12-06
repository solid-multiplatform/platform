package dev.solidmultiplatform.video;

import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import androidx.annotation.Keep;
import androidx.annotation.Nullable;
import androidx.media3.common.Player;
import androidx.media3.session.MediaSession;
import androidx.media3.session.MediaSessionService;

/**
 * Keeps a player playing while the app is not in the foreground. The app declares it in its
 * manifest (the CLI writes the entry for video.backgroundPlayback); the adapter hands it the
 * player of the loaded source. Media3 does the rest: a media session, the media notification,
 * and the foreground state while the player plays.
 *
 * The player belongs to the adapter. It is created, used and released on the application
 * looper, which is where every method here is called.
 */
@Keep
public final class PlaybackService extends MediaSessionService {
    @Nullable private static Player player;
    @Nullable private static PlaybackService running;
    @Nullable private MediaSession session;

    public static boolean isDeclared(Context context) {
        try {
            return context.getPackageManager()
                    .getServiceInfo(new ComponentName(context, PlaybackService.class), 0)
                    .enabled;
        } catch (PackageManager.NameNotFoundException ignored) {
            return false;
        }
    }

    /** Give the service the current player while the activity can start it. */
    public static void attach(Context context, Player next) {
        if (player == next) return;
        if (running != null && running.session != null) {
            running.session.setPlayer(next);
            player = next;
            return;
        }
        Player previous = player;
        player = next;
        try {
            context.startService(new Intent(context, PlaybackService.class));
        } catch (RuntimeException error) {
            player = previous;
            throw error;
        }
    }

    /** Drop this player's session before its owner releases the player. */
    public static void detach(Player current) {
        if (current != player) return;
        player = null;
        if (running != null) {
            running.releaseSession();
            running.stopSelf();
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        Player current = player;
        running = this;
        if (current != null) beginSession(current);
    }

    @Override
    public int onStartCommand(@Nullable Intent intent, int flags, int startId) {
        Player current = player;
        if (current == null) stopSelf(startId);
        else {
            if (session == null) beginSession(current);
            super.onStartCommand(intent, flags, startId);
        }
        return START_NOT_STICKY;
    }

    private void beginSession(Player current) {
        session = new MediaSession.Builder(this, current).build();
        addSession(session);
    }

    private void releaseSession() {
        if (session == null) return;
        removeSession(session);
        session.release();
        session = null;
    }

    @Nullable
    @Override
    public MediaSession onGetSession(MediaSession.ControllerInfo controllerInfo) {
        return session;
    }

    /** The app was swiped away: nothing is left to come back to, so playback ends. */
    @Override
    public void onTaskRemoved(@Nullable Intent rootIntent) {
        Player current = player;
        if (current != null) {
            current.pause();
            detach(current);
        }
    }

    @Override
    public void onDestroy() {
        if (running == this) running = null;
        releaseSession();
        super.onDestroy();
    }
}
