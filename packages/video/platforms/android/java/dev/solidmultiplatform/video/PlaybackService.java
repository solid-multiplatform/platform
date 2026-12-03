package dev.solidmultiplatform.video;

import android.content.Context;
import android.content.Intent;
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

    /**
     * The player to keep alive, or null for none. With a player the service starts, or takes
     * the new player into its session; with none it stops and its notification goes.
     */
    public static void attach(Context context, @Nullable Player next) {
        player = next;
        PlaybackService service = running;
        if (next == null) {
            if (service != null) service.stopSelf();
            return;
        }
        if (service != null && service.session != null) {
            service.session.setPlayer(next);
            return;
        }
        context.startService(new Intent(context, PlaybackService.class));
    }

    /** Whether the service is running: for the adapter's checks. */
    public static boolean isRunning() {
        return running != null;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        Player current = player;
        if (current == null) {
            stopSelf();
            return;
        }
        running = this;
        session = new MediaSession.Builder(this, current).build();
        addSession(session);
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
        if (current != null) current.pause();
        stopSelf();
    }

    @Override
    public void onDestroy() {
        if (running == this) running = null;
        if (session != null) {
            session.release();
            session = null;
        }
        super.onDestroy();
    }
}
