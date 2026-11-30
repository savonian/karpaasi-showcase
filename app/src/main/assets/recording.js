(() => {
  "use strict";
  window.recordCommand = async (action, args = {}) => {
    try {
      if (!window.Recorder) return {ok:false, error:"Open the Android app to record a workout."};
      let reply = JSON.parse(window.Recorder.call(action, JSON.stringify(args)));
      const deadline = Date.now() + 30000;
      while (reply.pending && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 60));
        reply = JSON.parse(window.Recorder.call("commandResult", JSON.stringify({token:reply.pending})));
      }
      return reply.pending ? {ok:false, error:"Check Today for your workout status before retrying."} : reply;
    } catch (error) {
      return {ok:false, error:"Could not read the recorder status. Open Today to check your workout."};
    }
  };
})();
