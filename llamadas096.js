(() => {
  'use strict';
  let active=null;
  const AC=window.AudioContext||window.webkitAudioContext;
  const make=(tag,text='')=>{const e=document.createElement(tag);e.textContent=text;return e;};
  const stopTracks=s=>s?.getTracks().forEach(t=>t.stop());
  function close(){
    const s=active;if(!s)return;active=null;
    clearInterval(s.tick);clearTimeout(s.timer);
    if(s.processor){s.processor.onaudioprocess=null;try{s.processor.disconnect();}catch{}}
    if(s.source)try{s.source.disconnect();}catch{}
    stopTracks(s.stream);
    if(s.ctx)try{s.ctx.close().catch(()=>{});}catch{}
    s.layer.remove();
  }
  function finish(s,data='',reason=''){
    if(active!==s)return;
    // Keep the layer through the end of the native click, so it cannot fall through to Godot.
    s.go.disabled=true;s.cancel.disabled=true;s.hint.textContent=reason||'Guardando…';
    setTimeout(()=>{
      if(active!==s)return;
      close();
      try{s.callback(data,reason);}finally{document.getElementById('canvas')?.focus({preventScroll:true});}
    },100);
  }
  function base64(buffer){
    const bytes=new Uint8Array(buffer);let binary='';
    for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
    return btoa(binary);
  }
  function wav(samples,rate){
    if(samples.length<rate*.1)throw Error('short');
    const out=new ArrayBuffer(44+samples.length*2),d=new DataView(out);
    const str=(at,txt)=>{for(let i=0;i<txt.length;i++)d.setUint8(at+i,txt.charCodeAt(i));};
    str(0,'RIFF');d.setUint32(4,36+samples.length*2,true);str(8,'WAVE');str(12,'fmt ');
    d.setUint32(16,16,true);d.setUint16(20,1,true);d.setUint16(22,1,true);
    d.setUint32(24,rate,true);d.setUint32(28,rate*2,true);d.setUint16(32,2,true);d.setUint16(34,16,true);
    str(36,'data');d.setUint32(40,samples.length*2,true);
    for(let i=0;i<samples.length;i++){const x=Math.max(-1,Math.min(1,samples[i]));d.setInt16(44+i*2,Math.round(x*(x<0?32768:32767)),true);}
    return base64(out);
  }
  function stop(s){
    if(active!==s||s.stopping)return;s.stopping=true;
    clearInterval(s.tick);clearTimeout(s.timer);
    s.go.disabled=true;
    try{
      if(!s.length)throw Error('empty');
      const samples=new Float32Array(s.length);let at=0;
      for(const chunk of s.chunks){samples.set(chunk,at);at+=chunk.length;}
      finish(s,wav(samples,s.ctx.sampleRate));
    }catch{finish(s,'','No se recibió una grabación válida. Inténtalo de nuevo.');}
    stopTracks(s.stream);
  }
  async function begin(s){
    if(active!==s)return;s.go.disabled=true;s.hint.textContent='Permite el acceso al micrófono…';
    try{
      if(!window.isSecureContext||!AC||!navigator.mediaDevices?.getUserMedia)throw Error('unsupported');
      // Capture raw PCM in a WebAudio graph: no Safari MediaRecorder/container decoding step.
      s.ctx=new AC();const resume=s.ctx.resume();resume.catch(()=>{});
      const stream=await navigator.mediaDevices.getUserMedia({audio:true,video:false});
      if(active!==s){stopTracks(stream);return;}
      s.stream=stream;await Promise.race([s.ctx.resume(),new Promise((_,reject)=>setTimeout(()=>reject(Error("resume")),5000))]);if(active!==s)return;
      s.source=s.ctx.createMediaStreamSource(stream);
      s.processor=s.ctx.createScriptProcessor(2048,1,1);
      s.gain=s.ctx.createGain();s.gain.gain.value=0;
      s.chunks=[];s.length=0;s.limit=Math.floor(s.ctx.sampleRate*s.seconds);
      s.processor.onaudioprocess=e=>{
        if(active!==s||s.stopping)return;
        const a=e.inputBuffer.getChannelData(0),n=Math.min(a.length,s.limit-s.length);
        if(n>0){s.chunks.push(a.slice(0,n));s.length+=n;}
        if(s.length>=s.limit)stop(s);
      };
      s.source.connect(s.processor);s.processor.connect(s.gain);s.gain.connect(s.ctx.destination);
      s.go.textContent='Parar y guardar';s.go.disabled=false;s.go.onclick=()=>stop(s);
      s.tick=setInterval(()=>{s.hint.textContent=`Grabando… ${(s.length/s.ctx.sampleRate).toFixed(1)} / ${s.seconds} s`;},100);
      s.timer=setTimeout(()=>stop(s),(s.seconds+2)*1000);
    }catch(e){if(active!==s)return;finish(s,'',e?.name==='NotAllowedError'?'Permite el micrófono en los ajustes de Safari.':'No se pudo iniciar el micrófono. Comprueba los permisos y vuelve a intentarlo.');}
  }
  async function fileChosen(s,file){
    if(active!==s||!file)return;s.go.disabled=true;s.hint.textContent='Abriendo audio…';
    try{
      if(file.size>25000000)throw Error('size');
      if(!AC)throw Error('unsupported');
      // Context is created/resumed during the actual chooser-button gesture.
      if(!s.ctx)s.ctx=new AC();
      const bytes=await file.arrayBuffer();
      const raw=new Uint8Array(bytes);
      // Vorbis is decoded by Godot, not by Safari.
      if(raw.length>35 && String.fromCharCode(...raw.subarray(0,4))==='OggS' && String.fromCharCode(...raw.subarray(28+raw[26],34+raw[26]))==='vorbis'){finish(s,base64(bytes));return;}
      let audio;
      try { audio=await new Promise((resolve,reject)=>s.ctx.decodeAudioData(bytes.slice(0),resolve,reject)); }
      catch(e) { if(bytes.byteLength<=2097152){finish(s,base64(bytes));return;} throw e; }
      if(active!==s)return;
      if(audio.duration>s.seconds+.05){s.hint.textContent=`Elige un audio de hasta ${s.seconds} segundos.`;s.go.disabled=false;return;}
      const n=Math.min(audio.length,Math.floor(s.seconds*audio.sampleRate));const mono=new Float32Array(n);
      for(let c=0;c<audio.numberOfChannels;c++){const ch=audio.getChannelData(c);for(let i=0;i<n;i++)mono[i]+=ch[i]/audio.numberOfChannels;}
      finish(s,wav(mono,audio.sampleRate));
    }catch(e){if(active===s){s.hint.textContent='No se pudo abrir ese audio. Prueba otro archivo MP3, M4A, WAV u OGG compatible.';s.go.disabled=false;}}
  }
  function panel(seconds,callback,importing){
    close();const layer=make('div'),card=make('div');
    layer.style.cssText='position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;background:#0009;padding:16px;box-sizing:border-box;touch-action:manipulation;';
    card.style.cssText='width:min(100%,360px);box-sizing:border-box;padding:18px;border:1px solid #ffcb32;border-radius:12px;background:#132840;color:white;font:16px system-ui;text-align:center;';
    const title=make('h3',importing?'Importar audio':'Grabar audio');title.style.color='#ffcb32';
    const hint=make('p',`Máximo ${seconds} segundos.`),go=make('button',importing?'Elegir archivo':'Empezar grabación'),cancel=make('button','Cancelar');
    for(const b of [go,cancel]){b.type='button';b.style.cssText='display:block;width:100%;margin:8px 0;padding:12px;border:0;border-radius:6px;font:600 16px system-ui;touch-action:manipulation;';}
    go.style.background='#ffcb32';go.style.color='#132840';cancel.style.background='#254d70';cancel.style.color='white';
    card.append(title,hint,go,cancel);layer.append(card);document.body.append(layer);
    // Avoid document-level touch/mouse listeners forwarding overlay gestures to the game.
    for(const type of ['touchstart','touchend','touchmove','pointerdown','pointerup','mousedown','mouseup','click','keydown','keyup'])layer.addEventListener(type,e=>e.stopPropagation());
    const s={layer,hint,go,cancel,callback,seconds:Math.max(1,Math.min(8,Number(seconds)||5))};active=s;
    cancel.onclick=()=>finish(s,'','Cancelado.');
    if(importing){
      const input=make('input');input.type='file';input.accept='audio/*,.mp3,.m4a,.aac,.wav,.ogg,.opus,.mp4';input.style.display='none';card.append(input);
      input.onchange=()=>fileChosen(s,input.files?.[0]);
      go.onclick=()=>{try{if(AC&&!s.ctx)s.ctx=new AC();s.ctx?.resume().catch(()=>{});}catch{}input.value='';input.click();};
    }else go.onclick=()=>begin(s);
  }
  window.SFRRecorder={open:(seconds,cb)=>panel(seconds,cb,false),pick:(seconds,cb)=>panel(seconds,cb,true),close};
})();
