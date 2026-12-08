/* Provider adapters. The server owns shared state; this module only controls the local iframe. */
window.TogetherPlayer = (() => {
  let provider = null, frame = null, ready = false, onLocalAction = () => {}, onReady = () => {};
  let suppressEventsUntil = 0, currentVideo = null, ytPlayer = null, ytApiPromise = null;
  let lastObservedPosition = null, lastObservedAt = 0, pollHandle = null, interactive = true;
  const suppressed = () => Date.now() < suppressEventsUntil;
  const suppress = (ms=900) => { suppressEventsUntil = Date.now()+ms; };

  function sendAction(action, position) {
    if (suppressed()) return;
    onLocalAction({action, position: Number.isFinite(position) ? position : getPosition()});
  }
  function getPosition() {
    try {
      if (provider === 'youtube' && ytPlayer) return ytPlayer.getCurrentTime() || 0;
      if (provider === 'rutube' && frame) {
        frame.contentWindow.postMessage(JSON.stringify({type:'player:getCurrentTime',data:{}}),'*');
      }
    } catch {}
    return Number.isFinite(lastObservedPosition) ? lastObservedPosition : 0;
  }
  function clear() {
    if (pollHandle) { clearInterval(pollHandle); pollHandle = null; }
    lastObservedPosition = null; lastObservedAt = 0;
    if (ytPlayer && typeof ytPlayer.destroy === 'function') { try { ytPlayer.destroy(); } catch {} }
    ytPlayer = null; frame = null; ready = false;
    document.getElementById('player-stage').innerHTML = '<div class="player-placeholder"><div class="loader"></div><span>Подготавливаем плеер...</span></div>';
  }
  function load(video, callbacks={}) {
    clear(); provider = video.platform; currentVideo = video;
    onLocalAction = callbacks.onAction || (()=>{}); onReady = callbacks.onReady || (()=>{});
    interactive = callbacks.interactive !== false;
    const stage = document.getElementById('player-stage');
    stage.classList.toggle('player-readonly', !interactive);
    if (provider === 'youtube') loadYouTube(video.id, stage);
    else if (provider === 'rutube') loadRutube(video.id, stage);
    else if (provider === 'vk') loadVK(video, stage);
  }
  function markReady() {
    ready = true; lastObservedPosition = null; lastObservedAt = Date.now();
    if (pollHandle) clearInterval(pollHandle);
    // YouTube does not expose a dedicated seek event; detect discontinuous jumps.
    if (provider === 'youtube') pollHandle = setInterval(() => {
      if (!ready || !ytPlayer || suppressed()) return;
      try {
        const now = Date.now(), pos = ytPlayer.getCurrentTime() || 0;
        if (lastObservedPosition !== null) {
          const elapsed = (now-lastObservedAt)/1000;
          const delta = pos-lastObservedPosition;
          if (Math.abs(delta) > 2.2 && Math.abs(delta-elapsed) > 1.8) sendAction('seek', pos);
        }
        lastObservedPosition = pos; lastObservedAt = now;
      } catch {}
    }, 500);
    onReady();
  }
  function loadRutube(id, stage) {
    frame = document.createElement('iframe'); frame.allow = 'autoplay; fullscreen; picture-in-picture'; frame.allowFullscreen = true;
    frame.src = `https://rutube.ru/play/embed/${encodeURIComponent(id)}?autoplay=1`;
    frame.title = 'RuTube video'; stage.replaceChildren(frame);
  }
  function loadVK(video, stage) {
    frame = document.createElement('iframe'); frame.allow = 'autoplay; fullscreen; picture-in-picture'; frame.allowFullscreen = true;
    if (video.embed) frame.src = video.embed;
    else {
      const [oid, id] = video.id.split('_');
      frame.src = `https://vk.com/video_ext.php?oid=${encodeURIComponent(oid)}&id=${encodeURIComponent(id)}`;
    }
    frame.title = 'VK Video'; stage.replaceChildren(frame);
    // VK embeds do not expose a consistently documented cross-origin playback API.
    // Keep the embed usable; shared control support is capability-dependent.
    frame.addEventListener('load', markReady, {once:true});
  }
  function loadYouTube(id, stage) {
    const div = document.createElement('div'); div.id = 'youtube-player'; stage.replaceChildren(div);
    ytApiPromise ||= new Promise(resolve => {
      if (window.YT && window.YT.Player) return resolve();
      const old = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => { if (old) old(); resolve(); };
      const script = document.createElement('script'); script.src = 'https://www.youtube.com/iframe_api'; document.head.appendChild(script);
    });
    ytApiPromise.then(() => {
      ytPlayer = new YT.Player('youtube-player', {
        videoId:id, width:'100%', height:'100%',
        playerVars:{playsinline:1,rel:0,origin:location.origin,autoplay:1,controls:interactive?1:0,disablekb:interactive?0:1},
        events:{
          onReady:markReady,
          onStateChange:e=>{
            if (e.data === YT.PlayerState.PLAYING) sendAction('play', ytPlayer.getCurrentTime());
            if (e.data === YT.PlayerState.PAUSED) sendAction('pause', ytPlayer.getCurrentTime());
            if (e.data === YT.PlayerState.ENDED) sendAction('pause', ytPlayer.getCurrentTime());
          }
        }
      });
    });
  }
  window.addEventListener('message', event => {
    if (!frame || event.source !== frame.contentWindow || provider !== 'rutube') return;
    let msg = event.data;
    try { if (typeof msg === 'string') msg = JSON.parse(msg); } catch { return; }
    if (!msg || typeof msg !== 'object') return;
    const type = msg.type || msg.event;
    if (type === 'player:ready') markReady();
    if (type === 'player:currentTime' && msg.data && Number.isFinite(msg.data.time)) {
      const now = Date.now(), pos = Number(msg.data.time);
      if (lastObservedPosition !== null && !suppressed()) {
        const elapsed = (now-lastObservedAt)/1000, delta = pos-lastObservedPosition;
        if (Math.abs(delta) > 2.2 && Math.abs(delta-elapsed) > 1.8) sendAction('seek', pos);
      }
      lastObservedPosition = pos; lastObservedAt = now;
    }
    if (type === 'player:changeState') {
      const state = msg.data && (msg.data.state || msg.data);
      if (state === 'playing') sendAction('play');
      if (state === 'paused' || state === 'stopped') sendAction('pause');
    }
  });
  function apply(state) {
    if (!ready) return;
    suppress(1200);
    const target = Number(state.position || 0);
    if (provider === 'youtube' && ytPlayer) {
      const current = ytPlayer.getCurrentTime() || 0;
      if (Math.abs(current-target) > 2.0) ytPlayer.seekTo(target, true);
      if (state.playing) ytPlayer.playVideo(); else ytPlayer.pauseVideo();
    } else if (provider === 'rutube' && frame) {
      const command = (type,data={}) => frame.contentWindow.postMessage(JSON.stringify({type,data}), '*');
      command('player:setCurrentTime',{time:target});
      if (state.playing) command('player:play'); else command('player:pause');
    } else if (provider === 'vk') {
      // No reliable public control API for arbitrary VK embed URLs.
    }
  }
  return {load, apply, getPosition, get ready(){return ready;}, get provider(){return provider;}};
})();
