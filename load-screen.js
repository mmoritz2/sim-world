// The loading screen. The browser can't repaint a page while the game builds its town on the
// main thread, but animations of transform and opacity run on the compositor thread and
// keep moving anyway, so the spinner and the "still working" line below stay alive through
// the longest wait. The game reports real progress and says when its first frame is on
// screen (scripts/app/load_screen.gd drives window.simWorldLoad); nothing here estimates.
// A start that fails says so here and asks for a reload: an error the page can see, or the
// game going quiet while the page is free to run, both end in that message, because the
// engine's own notice is gone by the time the town is being built.
(function () {
	// Seconds of free main thread with no word from the game before the screen gives up.
	// Blocked time doesn't count: the interval below can't tick while the thread is busy.
	const QUIET_LIMIT = 20;
	const FAILED_TITLE = "Sim World couldn\u2019t start";
	const FAILED_NOTE = 'Something went wrong while it was loading. Please reload the page to try again.';
	const UNUSED_VERTEX = '#version 300 es\nvoid main() { gl_Position = vec4(0.0); }\n';
	const UNUSED_FRAGMENT = '#version 300 es\nprecision lowp float;\nout vec4 color;\nvoid main() { color = vec4(0.0); }\n';

	const style = document.createElement('style');
	style.textContent = `
html, body { background: #163536; }
#status { background: transparent !important; z-index: 3; pointer-events: none; }
#status-splash, #status-progress { display: none !important; }
#sw-load {
	position: fixed; inset: 0; z-index: 2; isolation: isolate; overflow: auto; box-sizing: border-box;
	display: grid; grid-template-rows: 1fr auto; align-content: end; color: #fff8ec; background: #133033;
	padding: max(28px, env(safe-area-inset-top)) max(24px, env(safe-area-inset-right)) max(32px, env(safe-area-inset-bottom)) max(clamp(28px, 7vw, 116px), env(safe-area-inset-left));
	font: 500 16px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
	cursor: progress; transition: opacity .3s ease; text-align: left;
}
#sw-load::before, #sw-load::after { content: ''; position: absolute; inset: 0; z-index: -1; pointer-events: none; }
#sw-load::before {
	background: url('willow-market.webp') 65% 48% / cover no-repeat;
}
#sw-load::after {
	background: linear-gradient(90deg, #102d2f 0%, rgba(15,43,44,.95) 15%, rgba(15,43,44,.81) 34%, rgba(15,43,44,.13) 67%, rgba(15,43,44,.04)),
		linear-gradient(0deg, rgba(7,26,26,.63), transparent 43%);
}
#sw-load.sw-leaving { opacity: 0; pointer-events: none; }
.sw-brand { align-self: end; margin: 0 0 clamp(28px, 5.4vh, 62px); }
.sw-brand img { display: block; width: clamp(210px, 28vw, 390px); max-width: 100%; height: auto; }
.sw-location { display: flex; align-items: center; gap: 8px; margin: 14px 0 0; width: fit-content;
	font-size: 12px; font-weight: 700; letter-spacing: .18em; text-transform: uppercase; color: #a9e7c9; }
.sw-location svg { display: block; width: 16px; height: 16px; }
.sw-status { width: min(390px, 100%); box-sizing: border-box; margin: 0 0 clamp(8px, 9vh, 98px); }
.sw-heading, .sw-detail-row { display: flex; align-items: center; gap: 12px; }
#sw-title { margin: 0; font-size: clamp(19px, 2vw, 25px); font-weight: 630; line-height: 1.25; letter-spacing: -.025em; }
.sw-spinner { width: 14px; height: 14px; flex: none; box-sizing: border-box; border-radius: 50%; border: 2px solid #527572;
	border-top-color: #a9e7c9; border-right-color: #a9e7c9; animation: sw-turn 1.35s linear infinite; will-change: transform; }
@keyframes sw-turn { to { transform: rotate(360deg); } }
.sw-track { height: 5px; margin: 16px 0 9px; border-radius: 9px; overflow: hidden; background: rgba(190,225,210,.25); }
#sw-fill { width: 100%; height: 100%; border-radius: inherit; background: #94d7b7; transform-origin: left; transform: scaleX(0); transition: transform .23s ease-out; }
.sw-detail-row { align-items: baseline; justify-content: space-between; min-height: 1.5em; }
#sw-detail, #sw-note, .sw-amount { margin: 0; }
#sw-detail { color: #e0ebe2; font-size: 15px; font-variant-numeric: tabular-nums; }
.sw-amount { margin-left: auto; color: #b4eacb; font-size: 15px; font-weight: 650; font-variant-numeric: tabular-nums; }
#sw-note { color: #d2e2d8; font-size: 14px; line-height: 1.5; }
#sw-note:not(:empty) { margin-top: 10px; }
#sw-note.sw-late { opacity: 0; animation: sw-show .6s ease 20s forwards; }
@keyframes sw-show { to { opacity: 1; } }
#sw-retry { display: none; border: 0; border-radius: 7px; padding: 10px 20px; min-height: 44px; margin: 16px 0 0; cursor: pointer;
	background: #94d7b7; color: #163536; line-height: 1.4; font-family: inherit; font-weight: 650; font-size: 15px; }
#sw-retry:focus-visible { outline: 3px solid #fff8ec; outline-offset: 4px; }
#sw-load.sw-failed { cursor: default; }
#sw-load.sw-failed .sw-spinner, #sw-load.sw-failed .sw-track, #sw-load.sw-failed .sw-detail-row { display: none; }
#sw-load.sw-failed #sw-retry { display: inline-block; }
@media (max-width: 620px) and (orientation: portrait) {
	#sw-load { padding-left: max(24px, env(safe-area-inset-left)); }
	#sw-load::before { background-position: 60% 35%; }
	#sw-load::after { background: linear-gradient(0deg, #102d2f 0%, rgba(15,43,44,.97) 19%, rgba(15,43,44,.84) 39%, rgba(15,43,44,.09) 72%); }
	.sw-brand { margin-bottom: 30px; }
	.sw-status { margin-bottom: max(15px, 3vh); }
}
@media (max-height: 480px) {
	#sw-load { padding-top: max(12px, env(safe-area-inset-top)); padding-bottom: max(12px, env(safe-area-inset-bottom)); }
	.sw-brand { margin-bottom: 20px; }
	.sw-brand img { width: 185px; }
	.sw-location { margin-top: 8px; }
	.sw-status { margin-bottom: 5px; }
}
@media (prefers-reduced-motion: reduce) {
	#sw-load, #sw-fill { transition: none; }
	.sw-spinner { animation: none; }
	#sw-note.sw-late { opacity: 1; animation: none; }
}
`;
	document.head.appendChild(style);

	let root = null;
	let title = null;
	let detail = null;
	let fill = null;
	let amount = null;
	let track = null;
	let note = null;
	let gone = false;
	let building = false;
	let quiet = 0;
	let timer = 0;
	let reachedGame = false;
	let stopped = false;
	let stoppedEarly = false;
	let titleBefore = '';

	// Keep the live heading quiet while only the transferred byte count changes.
	function setTitle(text) {
		if (title.textContent !== text) title.textContent = text;
	}

	function setBar(fraction) {
		if (!fill || !Number.isFinite(fraction)) return;
		const value = Math.max(0, Math.min(1, fraction));
		const percent = String(Math.floor(value * 100));
		fill.style.transform = 'scaleX(' + value + ')';
		if (track.getAttribute('aria-valuenow') !== percent) track.setAttribute('aria-valuenow', percent);
		amount.textContent = percent + '%';
	}

	function setNote(text, late) {
		if (!note || (note.textContent === text && note.classList.contains('sw-late') === Boolean(late))) return;
		note.classList.remove('sw-late');
		note.textContent = text;
		if (late) note.classList.add('sw-late');
	}

	function leave() {
		if (gone) return;
		gone = true;
		clearInterval(timer);
		holding = false;
		window.requestAnimationFrame = realFrame;
		if (frameWaiters.length) realFrame(runFrameWaiters);
		if (!root) return;
		// The game goes by whether its canvas has the keyboard, and freezes while it hasn't.
		const canvas = document.getElementById('canvas');
		if (canvas && document.hasFocus()) canvas.focus();
		root.classList.add('sw-leaving');
		setTimeout(() => {
			if (gone) root.remove();
		}, 450);
	}

	// From here on the game has the main thread: the next repaint may be a long way off.
	function startBuilding() {
		if (building || gone || !root) return;
		building = true;
		title.textContent = 'Building Willow Bay';
		detail.textContent = 'Putting the streets, shops and neighbours together.';
		setBar(0);
		setNote('On a first visit, preparing the graphics can take a little longer.', true);
	}

	function showDownload() {
		const bar = document.getElementById('status-progress');
		if (building || !bar) return;
		const stored = window.simWorldStored;
		if (stored && !stored.checked) return;
		// The engine counts the expanded pack plus WebAssembly. Only the missing,
		// compressed game-data chunks belong in a download progress figure.
		if (stored && stored.chunked && stored.expectedFetch !== null) {
			if (stored.updating) {
				setTitle('Updating Sim World');
				detail.textContent = 'Reusing game files saved on this device.';
				setBar(Math.min(stored.kept / stored.totalBytes, 1));
				setNote('');
				return;
			}
			if (stored.fetched < stored.expectedFetch) {
				setTitle('Downloading game data');
				setBar(stored.fetched / stored.expectedFetch);
				detail.textContent = Math.floor(stored.fetched / 1000000) + ' of ' + Math.ceil(stored.expectedFetch / 1000000) + ' MB';
				setNote('');
				return;
			}
			setTitle('Opening Sim World');
			detail.textContent = stored.assembled ? 'Starting the game engine.' :
				(stored.expectedFetch === 0 ? 'Opening game files saved on this device.' : 'Opening game files.');
			setBar(stored.assembled ? 1 : stored.readyBytes / stored.totalBytes);
			setNote('');
			return;
		}
		if (!(bar.max > 1)) return;
		setBar(bar.value / bar.max);
		setTitle('Loading Sim World');
		detail.textContent = 'Reading game files.';
	}

	function failed() {
		const notice = document.getElementById('status-notice');
		return notice && notice.style.display === 'block';
	}

	// The start has stopped: no game code will run again to say so, and the engine's own
	// notice can't show once main() has returned, so this screen stays up with the message.
	function stop() {
		if (!root) {
			stoppedEarly = true;
			return;
		}
		if (gone || stopped || failed()) return;
		stopped = true;
		clearInterval(timer);
		titleBefore = title.textContent;
		root.classList.add('sw-failed');
		title.textContent = FAILED_TITLE;
		detail.textContent = '';
		setNote(FAILED_NOTE);
	}

	// Word from the game after all: whatever went wrong didn't stop it (an error from a
	// browser extension, say), so a good start must not stay marked as a failed one.
	function carryOn() {
		if (!stopped) return;
		stopped = false;
		root.classList.remove('sw-failed');
		title.textContent = titleBefore;
		setNote('');
		timer = setInterval(tick, 250);
	}

	// Errors with no error object are browser notices and other sites' scripts.
	window.addEventListener('error', (event) => {
		if (event.error) stop();
	});
	window.addEventListener('unhandledrejection', stop);

	function tick() {
		showDownload();
		if (failed()) {
			// The engine's notice would sit over this screen's title: its words move here.
			const notice = document.getElementById('status-notice');
			stopped = true;
			clearInterval(timer);
			titleBefore = title.textContent;
			root.classList.add('sw-failed');
			title.textContent = FAILED_TITLE;
			detail.textContent = '';
			setNote(notice.textContent);
			notice.style.display = 'none';
			return;
		}
		// The engine's shell removes #status when main() returns. Before that the page is
		// either downloading or blocked, and neither is the game going quiet.
		if (!building && document.getElementById('status')) return;
		quiet += 0.25;
		if (quiet < QUIET_LIMIT) return;
		// Once the game has been playable, a screen left up must not stand in its way.
		if (reachedGame) leave();
		else stop();
	}

	function build() {
		root = document.createElement('div');
		root.id = 'sw-load';
		root.setAttribute('role', 'region');
		root.setAttribute('aria-label', 'Sim World loading screen');
		root.innerHTML = '<div class="sw-brand"><img src="sim-world-wordmark.png" width="824" height="133" alt="Sim World">'
			+ '<p class="sw-location"><svg aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M16 8.5c0 4-6 9.4-6 9.4s-6-5.4-6-9.4a6 6 0 1 1 12 0Z"/><circle cx="10" cy="8.5" r="1.8"/></svg>Willow Bay</p></div>'
			+ '<div class="sw-status"><div class="sw-heading"><span class="sw-spinner" aria-hidden="true"></span><h1 id="sw-title" aria-live="polite">Starting Sim World</h1></div>'
			+ '<div class="sw-track" role="progressbar" aria-labelledby="sw-title" aria-describedby="sw-detail" aria-valuemin="0" aria-valuemax="100"><div id="sw-fill"></div></div>'
			+ '<div class="sw-detail-row"><p id="sw-detail">Checking game files.</p><span class="sw-amount" aria-hidden="true"></span></div>'
			+ '<p id="sw-note" aria-live="polite"></p><button id="sw-retry" type="button">Try again</button></div>';
		const retry = root.querySelector('#sw-retry');
		retry.addEventListener('click', () => location.reload());
		// Only the retry button needs keyboard focus before the game canvas takes over.
		root.addEventListener('mousedown', (event) => {
			if (event.target !== retry) event.preventDefault();
		});
		document.body.appendChild(root);
		title = document.getElementById('sw-title');
		detail = document.getElementById('sw-detail');
		fill = document.getElementById('sw-fill');
		track = root.querySelector('.sw-track');
		amount = root.querySelector('.sw-amount');
		note = document.getElementById('sw-note');
		timer = setInterval(tick, 250);
		if (stoppedEarly) stop();
	}

	// Runs `run` once the page has really painted (and handed the spinner to the compositor).
	function afterPaint(run) {
		let done = false;
		const go = () => {
			if (done) return;
			done = true;
			run();
		};
		if (document.hidden) nextTick(go);
		else {
			// A frame's rendering follows its callback, so this task comes after the paint.
			realFrame(() => nextTick(go));
			// In case the tab is hidden before that frame comes.
			setTimeout(go, 250);
		}
	}

	// The engine's main() can hold the main thread for seconds before the game's first step, so
	// it must not start before the screen is up. index.js declares the engine as the global
	// Godot; catching that assignment holds the module back until a first paint. Nothing
	// later may come between the engine's copyToFS and callMain: a task boundary there
	// makes every file open in Emscripten's FS several times slower (measured: +1.8 s).
	let godot;
	Object.defineProperty(window, 'Godot', {
		configurable: true,
		get: () => godot,
		set(factory) {
			godot = (config) => factory(config).then((module) => new Promise((resolve) => afterPaint(() => resolve(module))));
		},
	});

	// While the game builds the town it pauses at its steps and this page resumes it after each
	// repaint, with the engine's frames held back so nothing else of the game runs in between.
	// Hidden tabs get no frames at all, so from then until the game is up, everything here
	// falls back to a message loop in one; otherwise switching tabs would stop the start.
	const realFrame = window.requestAnimationFrame.bind(window);
	const wakeup = new MessageChannel();
	let holding = false;
	let frameWaiters = [];
	let resumeGame = null;
	function runFrameWaiters(time) {
		const waiters = frameWaiters;
		frameWaiters = [];
		waiters.forEach((waiter) => waiter(time));
	}
	function nextTick(run) {
		const channel = new MessageChannel();
		channel.port1.onmessage = run;
		channel.port2.postMessage(0);
	}
	wakeup.port1.onmessage = () => runFrameWaiters(performance.now());
	function askForFrame() {
		if (document.hidden) wakeup.port2.postMessage(0);
		else realFrame(runFrameWaiters);
	}
	window.requestAnimationFrame = function (callback) {
		if (gone || !resumeGame) return realFrame(callback);
		frameWaiters.push(callback);
		if (!holding && frameWaiters.length === 1) askForFrame();
		return 0;
	};
	document.addEventListener('visibilitychange', () => {
		if (document.hidden && !holding && frameWaiters.length) wakeup.port2.postMessage(0);
	});

	// Two ways to spend less time compiling shaders, the longest part of a first visit.
	if (window.WebGL2RenderingContext) {
		const prototype = WebGL2RenderingContext.prototype;
		// The engine waits for each shader's compile status before starting the next step, so
		// the browser compiles a program's two stages one after the other. The link that
		// follows reports any failure anyway, so answering here lets them run side by side.
		const shaderParameter = prototype.getShaderParameter;
		prototype.getShaderParameter = function (shader, name) {
			return name === this.COMPILE_STATUS ? true : shaderParameter.call(this, shader, name);
		};
		// The first time a material is used, Godot 4.7's compatibility renderer also compiles
		// four programs with its default settings, then compiles the ones it really draws
		// with. Those defaults assume a lightmap, and only an object with a lightmap ever draws
		// without DISABLE_LIGHTMAP, so in this game (no LightmapGI) the four are never used:
		// two thirds of all programs. They become empty ones that compile at once. A material
		// that does get a lightmap would stop drawing, so this has to go if lightmaps ever do.
		const shaderSource = prototype.shaderSource;
		prototype.shaderSource = function (shader, source) {
			if (source.includes('scene_data_block') && !source.includes('#define DISABLE_LIGHTMAP')) {
				source = this.getShaderParameter(shader, this.SHADER_TYPE) === this.VERTEX_SHADER ? UNUSED_VERTEX : UNUSED_FRAGMENT;
			}
			return shaderSource.call(this, shader, source);
		};
	}

	window.simWorldLoad = {
		// True from the first playable frame on (for the browser tests).
		playable: false,
		// The game will run in steps; `resume` continues it after pause().
		takeOver(resume) {
			resumeGame = resume;
			holding = true;
			quiet = 0;
			carryOn();
			startBuilding();
		},
		// What is happening now and how much of the work behind it is done (0 to 1).
		step(text, fraction) {
			quiet = 0;
			if (gone || !root) return;
			carryOn();
			if (!building) startBuilding();
			if (text) detail.textContent = text;
			setBar(fraction);
		},
		// The game has stopped at a step: let the page repaint, then carry on.
		pause() {
			afterPaint(() => {
				if (resumeGame) resumeGame();
			});
		},
		// The build is over: the engine's frames can run.
		run() {
			quiet = 0;
			holding = false;
			if (frameWaiters.length) askForFrame();
		},
		// The first playable frame has been drawn.
		ready() {
			reachedGame = true;
			window.simWorldLoad.playable = true;
			leave();
		},
		// Up again for a shorter wait, with the game's frames running as normal.
		again(text) {
			if (!root) return;
			gone = false;
			quiet = 0;
			building = true;
			stopped = false;
			root.classList.remove('sw-leaving', 'sw-failed');
			if (!root.isConnected) document.body.appendChild(root);
			title.textContent = text;
			detail.textContent = '';
			setBar(0);
			setNote('');
			clearInterval(timer);
			timer = setInterval(tick, 250);
		},
	};

	document.addEventListener('DOMContentLoaded', build);
})();
