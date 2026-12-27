// src/components/film/YouTubePlayer.tsx
// A YouTube video through YouTube's own player API, so the app knows when
// it's actually playing (for watch time) and can start and stop it at a
// second (for clips). Loads the API once, the first time it's needed.

import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";

declare global {
  interface Window { YT?: any; onYouTubeIframeAPIReady?: () => void }
}

let apiPromise: Promise<any> | null = null;
function loadApi(): Promise<any> {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (!apiPromise) {
    apiPromise = new Promise((resolve) => {
      const prev = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => { prev?.(); resolve(window.YT); };
      const s = document.createElement("script");
      s.src = "https://www.youtube.com/iframe_api";
      s.async = true;
      document.head.appendChild(s);
    });
  }
  return apiPromise;
}

export interface YouTubePlayerHandle {
  currentTime: () => number;
  duration: () => number;
  seekTo: (seconds: number) => void;
  play: () => void;
  pause: () => void;
  /** Swap to another video (or the same one) between two seconds. */
  load: (videoId: string, start?: number, end?: number) => void;
}

interface Props {
  videoId: string;
  start?: number;
  end?: number;
  autoplay?: boolean;
  /** Fill the parent's height (full screen) instead of a 16:9 box. */
  fill?: boolean;
  /** Hide YouTube's own full-screen button (when the page has its own that keeps its controls). */
  noFullscreen?: boolean;
  /** Called whenever playing starts or stops. */
  onPlayingChange?: (playing: boolean) => void;
  /** Reached the end (or the clip's end second). */
  onEnded?: () => void;
  /** The video can't be played here (embedding turned off, removed, private). */
  onError?: (message: string) => void;
}

const ERRORS: Record<number, string> = {
  2: "That link doesn't point at a YouTube video.",
  5: "This video can't play in the app.",
  100: "This video was removed or made private.",
  101: "The owner of this video doesn't allow it to play on other sites. Use Open in YouTube.",
  150: "The owner of this video doesn't allow it to play on other sites. Use Open in YouTube.",
};

const YouTubePlayer = forwardRef<YouTubePlayerHandle, Props>(function YouTubePlayer(
  { videoId, start, end, autoplay = false, fill = false, noFullscreen = false, onPlayingChange, onEnded, onError }, ref,
) {
  const host = useRef<HTMLDivElement>(null);
  const player = useRef<any>(null);
  const cb = useRef({ onPlayingChange, onEnded, onError });
  cb.current = { onPlayingChange, onEnded, onError };

  useEffect(() => {
    let dead = false;
    loadApi().then((YT) => {
      if (dead || !host.current) return;
      const el = document.createElement("div");
      host.current.innerHTML = "";
      host.current.appendChild(el);
      player.current = new YT.Player(el, {
        videoId,
        width: "100%", height: "100%",
        playerVars: {
          playsinline: 1, rel: 0, modestbranding: 1, autoplay: autoplay ? 1 : 0, ...(noFullscreen ? { fs: 0 } : {}),
          ...(start != null ? { start: Math.floor(start) } : {}),
          ...(end != null ? { end: Math.ceil(end) } : {}),
        },
        events: {
          onStateChange: (e: any) => {
            const playing = e.data === YT.PlayerState.PLAYING;
            cb.current.onPlayingChange?.(playing);
            if (e.data === YT.PlayerState.ENDED) cb.current.onEnded?.();
          },
          onError: (e: any) => cb.current.onError?.(ERRORS[e.data] ?? "This video can't play here."),
        },
      });
    });
    return () => {
      dead = true;
      cb.current.onPlayingChange?.(false);
      try { player.current?.destroy?.(); } catch { /* already gone */ }
      player.current = null;
    };
    // A new video makes a new player; start/end changes go through load().
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [videoId]);

  useImperativeHandle(ref, () => ({
    currentTime: () => { try { return player.current?.getCurrentTime?.() ?? 0; } catch { return 0; } },
    duration: () => { try { return player.current?.getDuration?.() ?? 0; } catch { return 0; } },
    seekTo: (s) => { try { player.current?.seekTo?.(Math.max(0, s), true); } catch { /* not ready */ } },
    play: () => { try { player.current?.playVideo?.(); } catch { /* not ready */ } },
    pause: () => { try { player.current?.pauseVideo?.(); } catch { /* not ready */ } },
    load: (id, s, e) => {
      try { player.current?.loadVideoById?.({ videoId: id, ...(s != null ? { startSeconds: s } : {}), ...(e != null ? { endSeconds: e } : {}) }); } catch { /* not ready */ }
    },
  }), []);

  return (
    <div style={fill
      ? { position: "absolute", inset: 0, background: "#000" }
      : { position: "relative", paddingTop: "56.25%", borderRadius: 10, overflow: "hidden", background: "#000" }}>
      <div ref={host} style={{ position: "absolute", inset: 0 }} />
    </div>
  );
});

export default YouTubePlayer;
