import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

// Accepts a Vite, preview, published or file:// URL. Uses Chromium CDP directly.
const browserPath = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const url = process.argv[2] ?? 'http://127.0.0.1:5173';
const profile = await mkdtemp(join(tmpdir(), 'bridge-horror-browser-'));
const browser = spawn(browserPath, ['--headless=new', '--no-first-run', '--no-default-browser-check',
  '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
  '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'],
{ windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
let socket;
const delay = (ms) => new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
try {
  const endpoint = await new Promise((resolveEndpoint, reject) => {
    let stderr = '';
    const timer = setTimeout(() => reject(new Error(`Chrome nÃ£o iniciou: ${stderr.slice(-1000)}`)), 45000);
    browser.once('error', (error) => { clearTimeout(timer); reject(error); });
    browser.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
      const match = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) { clearTimeout(timer); resolveEndpoint(match[1]); }
    });
  });
  socket = new WebSocket(endpoint);
  await new Promise((resolveOpen, reject) => {
    socket.addEventListener('open', resolveOpen, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  let sequence = 0;
  const pending = new Map();
  const errors = [];
  const networkRequests = [];
  const documentStatuses = new Map();
  const audioContexts = new Map();
  let standardCapture;
  socket.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data);
    if (message.id) {
      const request = pending.get(message.id);
      if (!request) return;
      clearTimeout(request.timer);
      pending.delete(message.id);
      if (message.error) request.reject(new Error(JSON.stringify(message.error)));
      else request.resolve(message.result);
    }
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails);
    if (message.method === 'Log.entryAdded' && message.params.entry.level === 'error') errors.push(message.params.entry);
    if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') errors.push(message.params.args);
    if (message.method === 'Network.requestWillBeSent' && /^https?:/.test(message.params.request.url)) {
      networkRequests.push(message.params.request.url);
    }
    if (message.method === 'Network.responseReceived' && message.params.type === 'Document') {
      const { url, status } = message.params.response;
      documentStatuses.set(url, status);
    }
    if (['WebAudio.contextCreated', 'WebAudio.contextChanged'].includes(message.method)) {
      const { contextId, contextState } = message.params.context;
      if (message.method === 'WebAudio.contextCreated' || audioContexts.has(contextId)) {
        audioContexts.set(contextId, contextState);
      }
    }
    if (message.method === 'WebAudio.contextWillBeDestroyed') audioContexts.delete(message.params.contextId);
  });
  const send = (method, params = {}, sessionId) => new Promise((resolveRequest, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 45000);
    pending.set(id, { resolve: resolveRequest, reject, timer });
    socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const command = (method, params = {}) => send(method, params, sessionId);
  const evaluate = async (expression) => {
    const response = await command('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    assert.equal(response.exceptionDetails, undefined, JSON.stringify(response.exceptionDetails));
    return response.result.value;
  };
  const waitFor = async (expression, message, timeout = 8000) => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (await evaluate(expression)) return;
      await delay(80);
    }
    const diagnostics = await evaluate(`({
      url: location.href,
      status: document.getElementById('start-status')?.textContent,
      pause: document.getElementById('pause-status')?.textContent,
      stages: window.startupStages,
    })`);
    assert.fail(`${message}: ${JSON.stringify({ diagnostics, errors })}`);
  };
  await command('Runtime.enable');
  await command('Log.enable');
  await command('Page.enable');
  await command('Network.enable');
  await command('WebAudio.enable');
  await command('Page.addScriptToEvaluateOnNewDocument',{source:`
    window.startupStages=[];
    window.addEventListener('bridge-startup',event=>{window.testGame=event.detail.game;startupStages.push(event.detail.stage);});
  `});
  await command('Emulation.setDeviceMetricsOverride',{width:1280,height:720,deviceScaleFactor:1,mobile:false});
  const scenarios=process.argv.slice(3);if(!scenarios.length)scenarios.push('normal','capture-reduced','audio-constructor','audio-resume','pointer-promise','pointer-throw','pointer-event','pointer-timeout','pointer-unsupported','pointer-void','renderer-retry','first-render-retry');
  const click=async selector=>{
    const point=await evaluate(`(()=>{const r=document.querySelector('${selector}').getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2};})()`);
    await command('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',clickCount:1,...point});
    await command('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,...point});
  };
  const press = async (code, key) => {
    await command('Input.dispatchKeyEvent', { type: 'keyDown', code, key });
    await command('Input.dispatchKeyEvent', { type: 'keyUp', code, key });
  };
  for(const scenario of scenarios){
    errors.length=0;
    audioContexts.clear();
    networkRequests.length = 0;
    const target=new URL(url);target.searchParams.set('debugStartup','1');
    if (target.protocol === 'file:') {
      await command('Network.setBlockedURLs', { urls: ['http://*', 'https://*'] });
    }
    const navigation = await command('Page.navigate', { url: target.href });
    assert.ok(!navigation.errorText, `${target.href}: ${navigation.errorText}`);
    const status = documentStatuses.get(target.href);
    assert.ok(!status || status < 400, `${target.href}: HTTP ${status}`);
    if (scenario === 'source-file') {
      await waitFor('document.getElementById("start-status")?.textContent.includes("dist/index.html")', 'Missing local source-file guidance');
      assert.equal(await evaluate('document.getElementById("start-btn").disabled'), true);
      assert.equal(await evaluate('document.querySelector("#start-status a")?.getAttribute("href")'), './dist/index.html');
      console.log(JSON.stringify({ url, scenario, errors }));
      continue;
    }
    await waitFor('Boolean(document.getElementById("start-btn"))&&!document.getElementById("start-btn").disabled','Start disabled',30000);
    await evaluate(`document.getElementById("graphics-quality").value="${['medium', 'high'].includes(scenario) ? scenario : 'low'}"`);
    await evaluate('document.getElementById("show-fps").checked = true');
    await evaluate(`document.getElementById("reduced-jumpscares").checked = ${scenario === 'capture-reduced'}`);
    await evaluate('document.getElementById("show-fps").dispatchEvent(new Event("change", { bubbles: true }))');
    if(scenario==='audio-constructor')await evaluate('window.AudioContext=class{constructor(){throw new Error("Injected unavailable audio device")}}');
    if(scenario==='audio-resume')await evaluate('Object.defineProperty(AudioContext.prototype,"state",{get:()=>"suspended"});AudioContext.prototype.resume=function(){return Promise.reject(new Error("Injected audio resume rejection"))}');
    if(scenario.startsWith('pointer-'))await evaluate(`(()=>{
      const canvas=document.getElementById('game');globalThis.nativeLock=canvas.requestPointerLock;
      if('${scenario}'==='pointer-promise')canvas.requestPointerLock=()=>Promise.reject(new DOMException('Injected denial','NotAllowedError'));
      if('${scenario}'==='pointer-throw')canvas.requestPointerLock=()=>{throw new DOMException('Injected denial','SecurityError')};
      if('${scenario}'==='pointer-event')canvas.requestPointerLock=()=>{setTimeout(()=>document.dispatchEvent(new Event('pointerlockerror')),0)};
      if('${scenario}'==='pointer-timeout')canvas.requestPointerLock=()=>{};
      if('${scenario}'==='pointer-unsupported')canvas.requestPointerLock=undefined;
      if('${scenario}'==='pointer-void')canvas.requestPointerLock=function(){nativeLock.call(this)?.catch(()=>{});};
    })()`);
    if(scenario==='renderer-retry')await evaluate(`(()=>{const canvas=document.getElementById('game'),original=canvas.getContext;canvas.getContext=function(...args){canvas.getContext=original;throw new Error('Injected first renderer failure')};})()`);
    if (scenario === 'first-render-retry') await evaluate(`
      window.addEventListener('bridge-startup', function inject(event) {
        if (event.detail.stage !== 'first-render') return;
        window.removeEventListener('bridge-startup', inject);
        event.detail.game.renderer.render = () => { throw new Error('Injected first frame failure'); };
      });
    `);
    await click('#start-btn');
    if(scenario.endsWith('-retry')){
      await waitFor(`!document.getElementById("start-btn").disabled&&document.getElementById("start-status").textContent.includes(${JSON.stringify(scenario.replace(/-retry$/, ''))})`,'Failure did not permit retry');
      assert.equal(await evaluate('document.getElementById("title-screen").classList.contains("hidden")'),false);
      errors.length=0;await delay(1500);await click('#start-btn');
      await delay(1000);console.log(JSON.stringify(await evaluate('({stage:globalThis.testGame?.startupStage,state:globalThis.testGame?.state,status:document.getElementById("start-status").textContent,disabled:document.getElementById("start-btn").disabled,stages:startupStages})')));
    }
    await waitFor('window.testGame?.state==="playing"&&startupStages.includes("first-render-completed")&&startupStages.includes("first-frame")','Scene did not start',30000);
    assert.equal(await evaluate('document.getElementById("title-screen").classList.contains("hidden")'),true);
    if(scenario.startsWith('pointer-')&&scenario!=='pointer-void'){
      await waitFor('!document.getElementById("pause-screen").classList.contains("hidden")&&document.getElementById("pause-status").textContent.includes("retry")','No mouse failure feedback',10000);
      assert.equal(await evaluate('testGame.player.enabled'),false);
      await evaluate('document.getElementById("game").requestPointerLock=nativeLock');
      await click('#resume-btn');
    }
    if(scenario.endsWith('-retry') && !await evaluate('document.pointerLockElement===document.getElementById("game")')) {
      await waitFor('!document.getElementById("pause-screen").classList.contains("hidden")','Retry lock status missing',6000);
      await delay(1500); await click('#resume-btn');
    }
    await waitFor('document.pointerLockElement===document.getElementById("game")&&testGame.player.enabled','No real pointer lock',10000);
    if (scenario === 'dynamics') {
      const checks = await evaluate(`(() => {
        const g = testGame, h = g.house, d = g.dynamics, director = g.director;
        const p = g.player, originalPosition = p.position.clone(), originalYaw = p.yaw;
        const passage = h.secretPassage;
        const closedCollider = h.staticColliders.includes(passage.collider);
        director.studyKeyScare();
        const revealTriggered = passage.target > 0;
        for (let i = 0; i < 8; i++) h.update(0.1, i * 0.1);
        const passageOpened = passage.passable && !h.staticColliders.includes(passage.collider);
        const mainDoorsRemain = h.doors.length === 3 && Boolean(h.props.frontDoor);

        p.position.set(0, 1.62, 0.5); p.yaw = 0; p.update(0, []);
        const context = {playerPosition: p.position, anomalyNearby: true};
        const table = h.props.hallTable, tableX = table.position.x;
        const corridorStarted = d.trigger('corridor-distortion', context);
        d.update(0.25, context);
        const corridorShifted = h.hallwayMood > 0 && table.position.x !== tableX;
        d.update(4, context);
        const corridorRestored = h.hallwayMood === 0 && Math.abs(table.position.x - tableX) < 1e-8;
        d.trigger('corridor-flicker', context); d.update(0.1, context);
        const flickerLocalized = h.hallwayMood > 0;
        d.update(2, context);
        const flickerRestored = h.hallwayMood === 0;

        p.position.set(6.5, 1.62, -1); p.yaw = 0; p.update(0, []);
        const chair = h.props.kitchenChair, chairStart = chair.position.clone();
        const chairMoved = d.trigger('kitchen-chair-drag', context);
        d.update(0.55, context);
        const chairShifted = chair.position.distanceTo(chairStart) > 0.02 &&
          chair.position.distanceTo(p.position) > chairStart.distanceTo(p.position);

        p.position.set(0, 1.62, 6.4); p.yaw = Math.PI; p.update(0, []);
        const targets = [h.props.studyDoor.target, h.props.bedroomDoor.target];
        const doorTriggered = d.trigger('supernatural-door', {playerPosition: p.position, anomalyNearby: true});
        const doorChanged = g.director.doorDisturbance &&
          g.director.doorDisturbance.door.target === g.director.doorDisturbance.forcedTarget;
        d.update(3, {playerPosition: p.position, anomalyNearby: true});
        const doorRestored = Math.abs(h.props.studyDoor.target - targets[0]) < 1e-8 &&
          Math.abs(h.props.bedroomDoor.target - targets[1]) < 1e-8;
        p.position.copy(originalPosition); p.yaw = originalYaw; p.update(0, h.getColliders());
        return {closedCollider, revealTriggered, passageOpened, mainDoorsRemain, corridorStarted,
          corridorShifted, corridorRestored, flickerLocalized, flickerRestored, chairMoved,
          chairShifted, doorTriggered, doorChanged, doorRestored};
      })()`);
      for (const name of ['closedCollider', 'revealTriggered', 'passageOpened', 'mainDoorsRemain',
        'corridorStarted', 'corridorShifted', 'corridorRestored', 'flickerLocalized', 'flickerRestored',
        'chairMoved', 'chairShifted', 'doorTriggered', 'doorChanged', 'doorRestored']) {
        assert.equal(checks[name], true, name);
      }
      assert.equal(errors.length, 0, JSON.stringify(errors));
      console.log(JSON.stringify({scenario, checks}));
      continue;
    }
    let benchmark = null;
    if (process.env.BENCHMARK_PERFORMANCE === '1') benchmark = await evaluate(`new Promise(resolve => {
      const samples = [];
      let previous = 0;
      let first = 0;
      const frame = now => {
        if (!first) first = now;
        if (previous) samples.push(now - previous);
        previous = now;
        if (now - first < 4000) return requestAnimationFrame(frame);
        const sorted = [...samples].sort((a, b) => a - b);
        const game = testGame;
        resolve({
          fps: samples.length / ((previous - first) / 1000),
          averageFrameMs: samples.reduce((sum, value) => sum + value, 0) / samples.length,
          p95FrameMs: sorted[Math.floor(sorted.length * 0.95)],
          renderCalls: game.renderer.info.render.calls,
          triangles: game.renderer.info.render.triangles,
          drawingBuffer: [game.canvas.width, game.canvas.height],
          adaptiveScale: game.adaptiveScale,
          heapUsedBytes: performance.memory?.usedJSHeapSize ?? null,
        });
      };
      requestAnimationFrame(frame);
    })`);
    if (benchmark) console.log(JSON.stringify({ scenario, benchmark }));
    const before=await evaluate('({z:testGame.player.position.z,yaw:testGame.player.yaw,frames:testGame.renderer.info.render.frame})');
    await command('Input.dispatchKeyEvent',{type:'keyDown',code:'KeyW',key:'w'});await delay(350);
    await command('Input.dispatchKeyEvent',{type:'keyUp',code:'KeyW',key:'w'});
    await command('Input.dispatchMouseEvent',{type:'mouseMoved',x:690,y:330,movementX:50,movementY:-30});
    await delay(150);
    const after=await evaluate('({z:testGame.player.position.z,yaw:testGame.player.yaw,frames:testGame.renderer.info.render.frame,state:testGame.state,house:!!testGame.house,monster:!!testGame.ghost,audio:testGame.audio.available,stages:startupStages})');
    assert.ok(after.z<before.z-.05,'W did not move the actual player');
    assert.ok(Math.abs(after.yaw-before.yaw)>.005,'Mouse did not rotate the camera');
    assert.ok(after.frames>before.frames,'Render loop stalled');assert.ok(after.house&&after.monster);
    await command('Input.dispatchKeyEvent',{type:'keyDown',code:'KeyF',key:'f'});
    await command('Input.dispatchKeyEvent',{type:'keyUp',code:'KeyF',key:'f'});
    assert.equal(await evaluate('testGame.player.flashlightOn'),false);
    await command('Input.dispatchKeyEvent',{type:'keyDown',code:'KeyF',key:'f'});
    await command('Input.dispatchKeyEvent',{type:'keyUp',code:'KeyF',key:'f'});
    assert.equal(await evaluate('testGame.player.flashlightOn'),true);
    assert.equal(await evaluate('document.getElementById("pause-screen").classList.contains("hidden")'),true);
    if (scenario === 'apparitions') {
      const result = await evaluate(`(() => {
        const g = testGame, director = g.director, ghost = g.ghost;
        const player = g.player, camera = g.camera;
        const position = player.position;
        const focus = position.clone();
        const shots = {};
        const events = [];
        g.renderer.setAnimationLoop(null);

        const sample = (label, trigger, placement) => {
          ghost.vanish();
          director.pending.length = 0;
          director.activeApparition = null;
          director.time += 20;
          trigger();
          const event = director.pending[0];
          if (placement) event.positions = [event.positions[placement]];
          director.time += 0.5;
          const {zone} = event;
          let found = false;
          for (const [x, z] of event.positions) {
            for (const distance of [1.85, 2.6, 3.5, 4.6, 6.4, 8]) {
              for (let i = 0; i < 24; i++) {
                const angle = i * Math.PI / 12;
                position.set(x + distance * Math.sin(angle), 1.62, z + distance * Math.cos(angle));
                if (position.x < zone.minX || position.x > zone.maxX ||
                    position.z < zone.minZ || position.z > zone.maxZ ||
                    g.house.getColliders().some(box => position.x > box.minX - 0.32 &&
                      position.x < box.maxX + 0.32 && position.z > box.minZ - 0.32 && position.z < box.maxZ + 0.32)) continue;
                camera.position.copy(position);
                camera.lookAt(focus.set(x, 2.05, z));
                if (!director._findApparitionPosition(event)) continue;
                found = true;
                break;
              }
              if (found) break;
            }
            if (found) break;
          }
          if (!found) throw new Error('No visible staging position for ' + label);
          let audioCues = 0;
          const cue = event.cue;
          event.cue = () => { audioCues++; cue(); };
          director._updateApparitions(position);
          if (ghost.mode !== 'apparition') throw new Error('Apparition did not trigger ' + label);
          const caught = ghost.update(0, position, 0);
          g._render(0);
          const angle = ghost.head.rotation.z;
          ghost.update(0.21, position, 0.41);
          g._render(0);
          shots[label] = g.canvas.toDataURL();
          const noClip = !director._apparitionPathBlocked(ghost.apparitionStart, ghost.apparitionEnd);
          const animated = angle !== ghost.head.rotation.z;
          ghost.update(event.duration, position, 1.8);
          events.push({label, audioCues, noClip, animated, caught, expired: ghost.mode === 'hidden'});
        };

        sample('corredor', () => director._hallway());
        const bedroom = g.house.props.bedroomDoor;
        bedroom.setOpen(true, 14);
        g.house.update(0.2, 0);
        sample('vao-da-porta', () => director._hallway(), 2);
        bedroom.setOpen(false, 14);
        g.house.update(0.2, 0);
        const doorway = position.clone().set(-0.5, 0, -1);
        const blockedClosedDoor = director._apparitionPathBlocked(doorway, doorway, true);
        bedroom.setOpen(true, 14);
        g.house.update(0.2, 0);
        sample('escritorio', () => director.studyKeyScare());
        sample('janela', () => director._diningWindow());

        director.stalkTimer = 0;
        g.keysFound = 2;
        director._maybeStartStalk(0.1, position);
        const randomStalk = ghost.mode === 'stalk';
        ghost.vanish();

        const cost = (head) => {
          let meshes = 0, triangles = 0;
          for (const mesh of head.children) {
            meshes++;
            triangles += (mesh.geometry.index?.count ?? mesh.geometry.attributes.position.count) / 3;
          }
          return {meshes, triangles};
        };
        return {
          shots, events, randomStalk, blockedClosedDoor,
          near: cost(ghost.face.head), distant: cost(ghost.distantHead),
          sharedGeometry: ghost.face.skull.geometry === g.capture.skull.geometry,
          sharedMaterial: ghost.face.skull.material === g.capture.skull.material,
        };
      })()`);
      assert.equal(result.events.length, 4);
      assert.ok(result.events.every(event => event.audioCues === 1 && event.noClip &&
        event.animated && !event.caught && event.expired), JSON.stringify(result.events));
      assert.ok(result.randomStalk && result.blockedClosedDoor && result.sharedGeometry && result.sharedMaterial);
      assert.ok(result.distant.meshes < result.near.meshes / 2 && result.distant.triangles < result.near.triangles / 2);
      const { shots, ...metrics } = result;
      if (process.env.APPARITION_SCREENSHOTS) {
        for (const [label, dataURL] of Object.entries(shots)) {
          await writeFile(join(process.env.APPARITION_SCREENSHOTS, label + '.png'), Buffer.from(dataURL.split(',')[1], 'base64'));
        }
      }
      console.log(JSON.stringify({ scenario, ...metrics }));
    }
    if (['normal', 'medium', 'high', 'escape', 'capture-reduced'].includes(scenario)) {
      await waitFor('testGame.audio.ctx?.state === "running"', 'Web Audio did not start');
      await waitFor('document.getElementById("performance-stats").textContent.includes("FPS")', 'Performance HUD did not update');
      if (process.env.STARTUP_SCREENSHOT) {
        const { data } = await command('Page.captureScreenshot', { format: 'jpeg', quality: 90 });
        await writeFile(process.env.STARTUP_SCREENSHOT, Buffer.from(data, 'base64'));
      }
      await evaluate(`
        window.approach = (type, id, radius, index) => {
          const g = testGame, p = g.player;
          const object = g.house.interactables.find(o => o.userData.interact.type === type &&
            (!id || o.userData.id === id || (o.userData.interact.door && o.userData.interact.door === g.house.props[id])));
          const target = object.getWorldPosition(p.position.clone());
          const angle = index * Math.PI / 8;
          const x = target.x + radius * Math.sin(angle), z = target.z + radius * Math.cos(angle);
          if (g.house.getColliders().some(box => {
            const dx = Math.max(box.minX - x, 0, x - box.maxX);
            const dz = Math.max(box.minZ - z, 0, z - box.maxZ);
            return dx * dx + dz * dz < 0.32 ** 2;
          })) return false;
          p.position.set(x, 1.62, z);
          p.velocity.set(0, 0, 0);
          p.pitch = 0;
          p.yaw = angle + Math.PI;
          p.update(0, []);
          g.interactionTarget = null;
          g._updateInteraction();
          return g.interactionTarget === object;
        };
      `);
      const near = async (type, label, id = null) => {
        for (const radius of [1.1, 0.8, 1.35, 0.5]) {
          for (let index = 0; index < 16; index++) {
            if (!await evaluate(`approach("${type}", ${JSON.stringify(id)}, ${radius}, ${index})`)) continue;
            assert.equal(await evaluate('document.querySelector("#prompt.visible #prompt-action")?.textContent'), label);
            return;
          }
        }
        assert.fail(`No reachable proximity prompt for ${type} ${id ?? ''}`);
      };
      const batteryCount = 'testGame.house.interactables.filter(o => o.userData.interact.type === "battery").length';
      const batteries = await evaluate(batteryCount);
      await near('note', 'Ler bilhete');
      await press('KeyE', 'e');
      assert.ok(await evaluate('testGame.hud.noteOpen && !document.querySelector("#prompt.visible")'));
      await press('KeyE', 'e');
      await near('battery', 'Coletar bateria');
      assert.equal(await evaluate(batteryCount), batteries);
      await press('KeyE', 'e');
      assert.equal(await evaluate(batteryCount), batteries - 1);
      await evaluate('testGame.player.position.set(0, 1.62, 0.8)');
      await waitFor('!document.querySelector("#prompt.visible")', 'Prompt remained out of range');

      await evaluate(`(() => {
        const g = testGame;
        const pickup = g.audio.pickup.bind(g.audio);
        const studyScare = g.director.studyKeyScare.bind(g.director);
        window.pickupSounds = 0;
        window.studyScares = 0;
        const countPickup = () => { pickupSounds++; pickup(); };
        g.audio = new Proxy(g.audio, {
          get: (audio, key) => key === "pickup" ? countPickup : audio[key],
        });
        g.director.studyKeyScare = () => { studyScares++; studyScare(); };
      })()`);
      const collect = async room => {
        const before = await evaluate('testGame.keysFound');
        const previousHUD = await evaluate('document.getElementById("keys").textContent');
        await near('key', 'Coletar chave', room);
        await delay(350);
        assert.equal(await evaluate('testGame.keysFound'), before, 'Proximity alone collected a key');
        assert.equal(await evaluate(`Boolean(testGame.house.keys.find(o => o.userData.id === "${room}")?.parent)`), true);
        await command('Input.dispatchKeyEvent', { type: 'keyDown', code: 'KeyE', key: 'e' });
        await command('Input.dispatchKeyEvent', { type: 'keyDown', code: 'KeyE', key: 'e', autoRepeat: true });
        await command('Input.dispatchKeyEvent', { type: 'keyUp', code: 'KeyE', key: 'e' });
        assert.equal(await evaluate('testGame.keysFound'), before + 1, `${room} key was not collected exactly once`);
        assert.notEqual(await evaluate('document.getElementById("keys").textContent'), previousHUD, 'Key HUD did not change');
        assert.equal(await evaluate('pickupSounds'), before + 1);
        if (room === 'study') assert.equal(await evaluate('studyScares'), 1);
        assert.equal(await evaluate(`testGame.house.keys.some(key => key.userData.id === "${room}")`), false);
      };
      const checks = await evaluate(`(() => {
        const g = testGame, p = g.player.position, h = g.house;
        const original = h.interactables;
        const position = p.clone();
        const direction = g.player.beamDirection.clone();
        const candidate = (x, y, z) => {
          const bounds = h.props.frontDoor.mesh.geometry.boundingBox.clone();
          bounds.min.set(x, y, z); bounds.max.copy(bounds.min);
          return {userData: {interact: {type: 'key', bounds}}};
        };
        const select = (x, z, ...objects) => {
          p.set(x, 1.62, z);
          h.interactables = objects;
          g.interactionTarget = null;
          return g._nearbyTarget();
        };
        try {
          const wall = select(-4.67, -3, candidate(-3.86, 0.8, -3)) === null;
          const door = select(-7.25, -0.48, candidate(-7.25, 0.8, -1.48)) === null;
          const furniture = select(6.5, 6.43, candidate(6.5, 0.6, 5.3)) === null;
          const a = candidate(0, 1.1, 3.5), b = candidate(0, 1.1, 4.5);
          g.player.beamDirection.set(0, 0, 1);
          const closest = select(0, 3.9, b, a) === a;
          const tie = select(0, 4, a, b) === b;
          g.interactionTarget = a;
          p.z = 4.01;
          const nearestAfterStep = g._nearbyTarget() === b;
          h.interactables = original;
          p.set(0, 1.62, 6.8);
          const start = performance.now();
          for (let i = 0; i < 3000; i++) g._nearbyTarget();
          return {wall, door, furniture, closest, tie, nearestAfterStep, selectionMs: (performance.now() - start) / 3000};
        } finally {
          h.interactables = original;
          p.copy(position);
          g.player.beamDirection.copy(direction);
          g._updateInteraction();
        }
      })()`);
      for (const name of ['wall', 'door', 'furniture', 'closest', 'tie', 'nearestAfterStep']) {
        assert.equal(checks[name], true, name);
      }
      assert.ok(checks.selectionMs < 1, 'Average proximity selection exceeded 1 ms');
      await near('frontdoor', 'Verificar sa\u00edda trancada');
      await press('KeyE', 'e');
      assert.equal(await evaluate('testGame.escaping'), false);
      await collect('kitchen');
      await near('door', 'Abrir porta', 'studyDoor');
      await press('KeyE', 'e');
      assert.equal(await evaluate('document.querySelector("#prompt.visible #prompt-action")?.textContent'), 'Fechar porta');
      await waitFor('testGame.house.props.studyDoor.isOpen && testGame.house.props.studyDoor.aabb() === null', 'Door did not swing and release its collider');
      await evaluate('document.exitPointerLock()');
      await waitFor('!testGame.player.enabled && !document.getElementById("pause-screen").classList.contains("hidden")', 'Pause did not appear');
      await click('#resume-btn');
      await delay(250); // Allow a slow headless renderer one frame to refresh the proximity prompt.
      const resumedPrompt = await evaluate('document.querySelector("#prompt.visible #prompt-action")?.textContent ?? null');
      assert.ok(resumedPrompt === null || resumedPrompt === 'Fechar porta', `Unexpected prompt after resume: ${resumedPrompt}`);
      await waitFor('testGame.player.enabled', 'Resume did not restore controls');
      const stats = await evaluate('({ calls: testGame.renderer.info.render.calls, triangles: testGame.renderer.info.render.triangles })');
      if (scenario === 'escape') {
        const aiMoved = await evaluate(`(() => {
          const game = testGame, ghost = game.ghost, realUpdate = ghost.update.bind(ghost);
          ghost.startChase(ghost.group.position.clone().set(0, 0, -7));
          const before = ghost.distanceTo(game.player.position);
          realUpdate(0.12, game.player.position, game.clock.elapsedTime);
          const moved = ghost.distanceTo(game.player.position) < before;
          ghost.vanish();
          ghost.update = () => false;
          return moved;
        })()`);
        assert.equal(aiMoved, true, 'Chase AI did not close the distance to the player');
        for (const room of ['bedroom', 'study']) await collect(room);
        await waitFor('testGame.keysFound === 3 && testGame.house.blackout && testGame.chaseActive', 'Finale did not start', 20000);
        // Keep the chase active, with enough distance to test the exit independently of capture.
        await evaluate('testGame.ghost.startChase(testGame.player.position.clone().set(0, 0, -7))');
        await near('frontdoor', 'Abrir sa\u00edda principal');
        await press('KeyE', 'e');
        await waitFor('testGame.escaping && testGame.house.props.frontDoor.isOpen', 'Front door did not unlock');
        await command('Input.dispatchKeyEvent', { type: 'keyDown', code: 'KeyW', key: 'w' });
        await waitFor('testGame.state === "escaped" && !document.getElementById("win-screen").classList.contains("hidden")', 'Walking through the door did not complete the game');
        await command('Input.dispatchKeyEvent', { type: 'keyUp', code: 'KeyW', key: 'w' });
        await click('#again-btn');
      } else {
        await evaluate(`(() => {
          const g = testGame;
          const audio = g.audio;
          const ctx = audio.ctx;
          const createOscillator = ctx.createOscillator.bind(ctx);
          const report = window.captureReport = {
            starts: 0, ends: 0, frames: 0, cues: [], menuEarly: false,
            inputBlocked: true, directorFrozen: true, ghostFrozen: true, noOtherScare: true,
            minJaw: 1, maxJaw: 0, maxShake: 0, minDistance: Infinity,
            maxDistance: 0, minClearance: Infinity, audioStops: 0, voices: 0,
          };
          const resources = new Set();
          g.capture.scene.traverse(object => {
            if (object.geometry) resources.add(object.geometry);
            if (object.material) resources.add(object.material);
          });
          const events = new Map();
          sessionStorage.removeItem('capture-disposal');
          for (const resource of resources) {
            resource.addEventListener('dispose', () => {
              events.set(resource, (events.get(resource) ?? 0) + 1);
              sessionStorage.setItem('capture-disposal', JSON.stringify({
                expected: resources.size, disposed: events.size,
                duplicates: [...events.values()].filter(count => count > 1).length,
                contextClosed: ctx.state === 'closed',
              }));
            });
          }
          ctx.addEventListener('statechange', () => {
            const result = JSON.parse(sessionStorage.getItem('capture-disposal'));
            if (ctx.state === 'closed' && result) {
              result.contextClosed = true;
              sessionStorage.setItem('capture-disposal', JSON.stringify(result));
            }
          });
          g.audio = new Proxy(audio, {
            get(target, key) {
              if (key === 'playCaptureCue') return (phase, duration, reduced) => {
                const cue = {phase, time: g.capture.time, reduced};
                const createGain = ctx.createGain.bind(ctx);
                // Capture voice envelopes use the same master output as the rest of the game.
                ctx.createGain = () => {
                  const gain = createGain();
                  const ramp = gain.gain.exponentialRampToValueAtTime.bind(gain.gain);
                  gain.gain.exponentialRampToValueAtTime = (value, time) => {
                    cue.peak = Math.max(cue.peak ?? 0, value);
                    return ramp(value, time);
                  };
                  return gain;
                };
                ctx.createOscillator = () => { report.voices++; return createOscillator(); };
                try { target.playCaptureCue(phase, duration, reduced); }
                finally {
                  ctx.createOscillator = createOscillator;
                  ctx.createGain = createGain;
                  report.cues.push(cue);
                }
              };
              if (key === 'stopCaptureAudio') return () => {
                report.audioStops++;
                return target.stopCaptureAudio();
              };
              return target[key];
            },
          });
          const menu = document.getElementById('death-screen');
          const captureFade = document.getElementById('capture-fade');
          const render = g._renderCapture.bind(g);
          const bounds = g.capture.skull.geometry.boundingSphere;
          const probe = g.camera.position.clone();
          window.addEventListener('bridge-startup', event => {
            if (event.detail.stage === 'capture-started') {
              report.starts++;
              report.startTime = performance.now();
              report.initialTurn = g.capture.startRotation.angleTo(g.capture.facing);
              report.startedLocked = document.pointerLockElement === g.canvas;
              window.capturePlayerPosition = g.player.position.clone();
              window.captureGhostPosition = g.ghost.group.position.clone();
              window.captureDirectorTime = g.director.time;
            }
            if (event.detail.stage === 'capture-completed') {
              report.ends++;
              report.durationMs = performance.now() - report.startTime;
            }
          });
          g._renderCapture = () => {
            render();
            const c = g.capture;
            const distance = c.model.position.distanceTo(g.camera.position);
            const jaw = c.skull.morphTargetInfluences[0];
            report.frames++;
            report.menuEarly ||= !menu.classList.contains('hidden');
            report.inputBlocked &&= !g.player.enabled && g.player.position.equals(capturePlayerPosition) &&
              !document.querySelector('#prompt.visible');
            report.ghostFrozen &&= g.ghost.group.position.equals(captureGhostPosition);
            report.directorFrozen &&= g.director.time === captureDirectorTime;
            report.noOtherScare &&= !document.body.classList.contains('shake') &&
              Number(document.getElementById('flash').style.opacity) === 0;
            report.minJaw = Math.min(report.minJaw, jaw);
            report.maxJaw = Math.max(report.maxJaw, jaw);
            report.minDistance = Math.min(report.minDistance, distance);
            report.maxDistance = Math.max(report.maxDistance, distance);
            if (c.model.visible) {
              probe.copy(bounds.center).applyMatrix4(c.skull.matrixWorld).applyMatrix4(g.camera.matrixWorldInverse);
              report.minClearance = Math.min(report.minClearance, -probe.z - bounds.radius - g.camera.near);
            }
            if (c.phase === 'presence') {
              report.maxShake = Math.max(report.maxShake, g.camera.quaternion.angleTo(c.facing));
              if (!report.visible) {
                const gl = g.renderer.getContext();
                const width = Math.floor(gl.drawingBufferWidth / 2);
                const height = Math.floor(gl.drawingBufferHeight * 0.75);
                const pixels = new Uint8Array(width * height * 4);
                gl.readPixels(Math.floor((gl.drawingBufferWidth - width) / 2),
                  Math.floor((gl.drawingBufferHeight - height) / 2), width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
                let lit = 0, neutral = 0;
                for (let i = 0; i < pixels.length; i += 4) {
                  if (pixels[i + 1] > 32) lit++;
                  if (pixels[i + 1] > 32 && Math.max(pixels[i], pixels[i + 1], pixels[i + 2]) -
                      Math.min(pixels[i], pixels[i + 1], pixels[i + 2]) <= 2) neutral++;
                }
                report.lit = lit / (width * height);
                report.neutral = neutral / Math.max(1, lit);
                report.visible = report.lit > 0.06 && report.neutral > 0.99;
                if (report.visible && ${Boolean(process.env.CAPTURE_SCREENSHOT)}) {
                  window.captureScreenshot = g.canvas.toDataURL();
                }
              }
            }
            if (c.phase === 'fade') report.fadeSeen ||= Number(captureFade.style.opacity) > 0;
          };
          // Let the actual Ghost.update() collision trigger the capture on the next frame.
          const p = g.player.position;
          g.player.yaw = 0;
          g.player.pitch = 0;
          g.player.keys = {};
          g.player.velocity.set(0, 0, 0);
          g.player.update(0, []);
          const spawn = p.clone().setY(0);
          spawn.x += 0.51;
          g.hud.flash('#fff', 0.1, 500);
          g.hud.shake();
          g.ghost.startChase(spawn);
        })()`);
        await waitFor('testGame.state === "capture-jumpscare"', 'Ghost collision did not start capture');
        await evaluate('testGame._onCaught()');
        await command('Input.dispatchKeyEvent', { type: 'keyDown', code: 'KeyW', key: 'w' });
        await press('KeyE', 'e');
        await waitFor('testGame.state === "caught" && !document.getElementById("death-screen").classList.contains("hidden")',
          'Defeat screen did not follow capture', 12000);
        await command('Input.dispatchKeyEvent', { type: 'keyUp', code: 'KeyW', key: 'w' });
        const capture = await evaluate('captureReport');
        const reduced = scenario === 'capture-reduced';
        assert.equal(await evaluate('testGame.capture.reduced'), reduced);
        assert.equal(capture.starts, 1);
        assert.equal(capture.ends, 1);
        assert.ok(capture.frames > 5 && capture.durationMs > 1800 && capture.durationMs < 2800, JSON.stringify(capture));
        assert.equal(capture.menuEarly, false);
        assert.ok(capture.startedLocked && capture.inputBlocked && capture.ghostFrozen && capture.directorFrozen && capture.noOtherScare);
        assert.ok(capture.visible, JSON.stringify(capture));
        assert.ok(capture.initialTurn > 0.25 && capture.maxDistance - capture.minDistance > 0.28 &&
          capture.maxJaw - capture.minJaw > 0.3 && capture.minClearance > 0 && capture.fadeSeen, JSON.stringify(capture));
        assert.deepEqual(capture.cues.map(cue => cue.phase), ['approach', 'presence', 'fade']);
        assert.equal(capture.voices, 3);
        assert.equal(capture.audioStops, 1);
        for (const [index, time] of [0.3, 0.7, 1.6].entries()) {
          const cue = capture.cues[index];
          assert.ok(cue.time >= time && cue.time - time < 0.28 && cue.peak > 0, JSON.stringify(capture.cues));
          assert.equal(cue.reduced, reduced);
        }
        if (!reduced) standardCapture = capture;
        if (reduced && standardCapture) {
          assert.ok(capture.maxShake < standardCapture.maxShake * 0.45);
          assert.ok(capture.cues[1].peak < standardCapture.cues[1].peak * 0.55);
        }
        if (process.env.CAPTURE_SCREENSHOT && !reduced) {
          const dataURL = await evaluate('captureScreenshot');
          await writeFile(process.env.CAPTURE_SCREENSHOT, Buffer.from(dataURL.split(',')[1], 'base64'));
        }
        console.log(JSON.stringify({scenario, capture}));
        await click('#retry-btn');
      }
      await waitFor('document.getElementById("title-screen")?.classList.contains("hidden") === false && document.getElementById("start-btn")?.disabled === false', 'Restart did not reload the title');
      await click('#start-btn');
      await waitFor('window.testGame?.player.enabled && testGame.firstRendered && testGame.keysFound === 0', 'Second game did not start cleanly', 30000);
      assert.equal(await evaluate('testGame.house.keys.length'), 3);
      assert.equal(await evaluate(batteryCount), batteries);
      if (scenario !== 'escape') {
        const disposal = await evaluate('JSON.parse(sessionStorage.getItem("capture-disposal"))');
        assert.ok(disposal.expected > 0 && disposal.disposed === disposal.expected &&
          disposal.duplicates === 0 && disposal.contextClosed, JSON.stringify(disposal));
        assert.equal(await evaluate('document.getElementById("reduced-jumpscares").checked'), scenario === 'capture-reduced');
        assert.equal(await evaluate('testGame.capture.time === undefined && testGame.capture.scene !== testGame.scene'), true);
        console.log(JSON.stringify({scenario, disposal}));
      }
      const activeAudioContexts = [...audioContexts.values()].filter(state => state !== 'closed').length;
      assert.equal(activeAudioContexts, 1, 'An obsolete audio context remained active after restart');
      console.log(JSON.stringify({ interactions: ['note', 'battery', 'manual key', 'door'], checks, pause: true, restart: true,
        activeAudioContexts, completedEscape: scenario === 'escape', ...stats }));
    }
    if (target.protocol === 'file:') assert.deepEqual(networkRequests, [], 'Local build attempted HTTP requests');
    assert.deepEqual(errors,[],`Browser errors: ${JSON.stringify(errors)}`);
    const report={url,scenario,benchmark,moved:before.z-after.z,rotated:after.yaw-before.yaw,renderedFrames:after.frames-before.frames,audio:after.audio,stages:after.stages};
    console.log(JSON.stringify(report));
    await evaluate('document.exitPointerLock()');await delay(200);
  }
  await send('Browser.close');
} finally {
  socket?.close();
  if (browser.exitCode === null) await Promise.race([once(browser, 'exit'), delay(3000)]);
  if (browser.exitCode === null) browser.kill();
  // O Ãºnico diretÃ³rio removido Ã© o perfil temporÃ¡rio criado por este teste.
  const absoluteProfile = resolve(profile);
  assert.equal(dirname(absoluteProfile), resolve(tmpdir()));
  assert.ok(absoluteProfile.split(/[\\/]/).at(-1).startsWith('bridge-horror-browser-'));
  try {
    await rm(absoluteProfile, { recursive: true, force: true, maxRetries: 1, retryDelay: 100 });
  } catch (error) {
    // Crashpad pode manter arquivos abertos apÃ³s o Chrome sair no Windows.
    if (!['EBUSY', 'EPERM', 'EACCES'].includes(error.code)) throw error;
    console.warn('Perfil temporÃ¡rio do Chrome ainda em uso; mantido no diretÃ³rio temporÃ¡rio.');
  }
}





