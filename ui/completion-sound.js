(() => {
  'use strict';
  // Only live completion events trigger sound, never history rendering or refresh.
  window.createKeeperCompletionSound = ({agent}) => {
    const seen = new Set();
    function notify(event) {
      if (!event?.responseId || !['complete','failed'].includes(event.status)) return;
      if (event.sessionId !== agent.selected && !agent.sessions.some(s => s.id === event.sessionId)) return;
      const key = 'keeper-completion-sound:' + (agent.ownerKey || 'guest') + ':' + event.responseId;
      if (seen.has(key)) return;
      seen.add(key);
      if (seen.size > 256) seen.delete(seen.values().next().value);
      try {
        if (sessionStorage.getItem(key)) return;
        sessionStorage.setItem(key, '1');
        if (localStorage.getItem('keeper-approval-muted') === 'true') return;
      } catch {}
      const context = agent.approvalAudio;
      if (!context || context.state !== 'running') return;
      const failed = event.status === 'failed' || ['tests_failed','incomplete'].includes(event.outcome);
      const notes = failed ? [440,330,220] : [523.25,659.25,783.99];
      try {
        notes.forEach((frequency,index) => {
          const oscillator = context.createOscillator(), gain = context.createGain();
          oscillator.type = 'sine'; oscillator.frequency.value = frequency;
          oscillator.connect(gain); gain.connect(context.destination);
          const start = context.currentTime + index * 0.18;
          gain.gain.setValueAtTime(0.001,start);
          gain.gain.linearRampToValueAtTime(0.18,start + 0.02);
          gain.gain.exponentialRampToValueAtTime(0.001,start + 0.28);
          oscillator.onended = () => { oscillator.disconnect(); gain.disconnect(); };
          oscillator.start(start); oscillator.stop(start + 0.3);
        });
      } catch {}
    }
    return {notify};
  };
})();
