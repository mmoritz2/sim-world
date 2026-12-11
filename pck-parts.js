// Loads the game data (index.pck) from the chunks tools/web/chunk_pck.py splits it into,
// since GitHub refuses files over 100 MB. index.pck.json lists the chunks in order, each
// named after a hash of its bytes, so an update only changes the chunks whose files
// changed. With no index.pck.json at all (a plain local export) the whole index.pck is fetched.
//   Faster: PARALLEL chunks download at once (still handed to the game in order, with the
//   zero padding between them filled in).
//   Remembered: every chunk is kept in one Cache Storage cache under its hash name, so a
//   later visit, even after an update, only downloads chunks it has never seen. Once the
//   game has its data, chunks the current build no longer uses are deleted. Without Cache
//   Storage (or when it is full) it simply downloads.
(function () {
	const realFetch = window.fetch.bind(window);
	// 8 rather than 6 hides request latency behind the ~3 MB chunks (measured at 60 ms RTT).
	const PARALLEL = 8;
	const RETRIES = 2;
	const RETRY_DELAY = 1000;
	const CACHE = 'sim-world-pck-chunks';
	const ENGINE_CACHE = 'sim-world-engine';
	let engineRequest = null;
	const finishedPacks = new WeakMap();
	// Earlier builds cached whole 45 MB parts per version under 'sim-world-pck-<version>'.
	const OLD_CACHE_PREFIX = 'sim-world-pck-';
	const OLD_PART_SIZE = 45 * 1024 * 1024;
	const RELOADED = 'sim-world-pck-reloaded';
	// Where the game data is coming from, so the loading screen can tell a first visit from an update.
	const loadStats = () => ({ checked: false, chunked: false, kept: 0, fetched: 0, expectedFetch: null, readyBytes: 0, totalBytes: 0, assembled: false });
	window.simWorldStored = loadStats();

	// [{o: offset, s: size, url, data}] in order, or null for an unknown manifest.
	function segmentsOf(manifest) {
		if (!manifest || !(manifest.size >= 0)) return null;
		if (Array.isArray(manifest.segments)) {
			return manifest.segments.map((segment) => ({
				o: segment.o,
				s: segment.s,
				url: segment.h ? 'index.pck.' + segment.h : null,
				hash: segment.h,
				wire: segment.gz,
				raw: segment.raw,
				data: segment.d,
			}));
		}
		if (manifest.parts > 0) {
			const segments = [];
			for (let index = 0; index < manifest.parts; index += 1) {
				const o = index * OLD_PART_SIZE;
				segments.push({ o, s: Math.min(OLD_PART_SIZE, manifest.size - o), url: 'index.pck.' + index + '?v=' + manifest.version });
			}
			return segments;
		}
		return null;
	}

	async function openCache() {
		try {
			if (typeof caches === 'undefined') return null;
			// Old per-version parts can never be used again; free their space before downloading.
			for (const name of await caches.keys()) {
				if (name.startsWith(OLD_CACHE_PREFIX) && name !== CACHE) caches.delete(name).catch(() => {});
			}
			return await caches.open(CACHE);
		} catch (error) {
			return null;
		}
	}

	async function fromCache(cache, segment) {
		if (!cache) return null;
		try {
			// Cache decompressed chunks under the previous format's hash so
			// installed copies can upgrade without redownloading shared art.
			const hit = await cache.match(cacheKey(segment));
			if (!hit) return null;
			const bytes = new Uint8Array(await hit.arrayBuffer());
			if (bytes.length === segment.s) return bytes;
			cache.delete(cacheKey(segment)).catch(() => {});
		} catch (error) {
			// Unreadable cache: download instead.
		}
		return null;
	}

	// A chunk's name is the start of its SHA-256, so a bad download never reaches the cache,
	// where it would otherwise outlive every update that keeps that chunk.
	async function matchesName(bytes, segment) {
		if (!segment.hash || typeof crypto === 'undefined' || !crypto.subtle) return true;
		const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
		return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('').startsWith(segment.hash);
	}

	function cacheKey(segment) {
		return segment.raw ? 'index.pck.' + segment.raw : segment.url;
	}

	async function download(segment, attempt) {
		// A retry skips the HTTP cache in case it holds a broken copy.
		const response = await realFetch(segment.url, attempt ? { cache: 'reload' } : undefined);
		if (!response.ok) throw new Error('HTTP ' + response.status);
		const bytes = new Uint8Array(await response.arrayBuffer());
		if (bytes.length !== (segment.wire || segment.s)) throw new Error('incomplete download');
		if (!(await matchesName(bytes, segment))) throw new Error('damaged download');
		if (!segment.wire) return bytes;
		if (typeof DecompressionStream === 'undefined') throw new Error('browser needs gzip support');
		const stream = new Response(bytes).body.pipeThrough(new DecompressionStream('gzip'));
		const decoded = new Uint8Array(await new Response(stream).arrayBuffer());
		if (decoded.length !== segment.s || !(await matchesName(decoded, { hash: segment.raw }))) {
			throw new Error('damaged game data');
		}
		return decoded;
	}

	async function getSegment(cache, segment, knownKeys, stats) {
		if (segment.data !== undefined) return Uint8Array.from(atob(segment.data), (c) => c.charCodeAt(0));
		const expectedHit = knownKeys && knownKeys.has(cacheKey(segment));
		const cached = expectedHit || !knownKeys ? await fromCache(cache, segment) : null;
		if (cached) {
			stats.kept += cached.length;
			return cached;
		}
		// Storage can be evicted while the game loads, or a stored chunk can be damaged.
		if (expectedHit) stats.expectedFetch += segment.wire || segment.s;
		let problem = null;
		for (let attempt = 0; attempt <= RETRIES; attempt += 1) {
			if (attempt) await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY * attempt));
			try {
				const bytes = await download(segment, attempt);
				stats.fetched += segment.wire || bytes.length;
				if (cache) {
					try {
						cache.put(cacheKey(segment), new Response(bytes)).catch(() => {});
					} catch (error) {
						// Not cached this time: fine, it was downloaded.
					}
				}
				return bytes;
			} catch (error) {
				problem = error;
			}
		}
		throw new Error('Could not download game data ' + segment.url + ' (' + (problem && problem.message) + ')');
	}

	// Deletes cached chunks the current build doesn't use, once the game has all its data.
	async function tidy(cache, segments) {
		if (!cache) return;
		try {
			const keep = new Set(segments.map(cacheKey).filter(Boolean));
			for (const request of await cache.keys()) {
				if (!keep.has(request.url.slice(request.url.lastIndexOf('/') + 1))) await cache.delete(request);
			}
		} catch (error) {
			// Left for the next visit.
		}
	}

	// Godot's progress wrapper never hears about a failed stream, so the bar would just stop.
	// One reload picks up a fresh chunk list (a new build may have replaced this one
	// mid-download); if that doesn't help, it says so.
	function giveUp(error) {
		console.error(error);
		try {
			if (!sessionStorage.getItem(RELOADED)) {
				sessionStorage.setItem(RELOADED, '1');
				location.reload();
				return;
			}
		} catch (problem) {
			// No session storage to remember the reload in: just show the message.
		}
		const notice = typeof document !== 'undefined' && document.getElementById('status-notice');
		if (!notice) return;
		notice.textContent = typeof DecompressionStream === 'undefined' ? 'Update your browser to load compressed game data.' : 'The game data could not be downloaded. Check your connection, then reload the page.';
		notice.style.display = 'block';
		const progress = document.getElementById('status-progress');
		if (progress) progress.style.display = 'none';
	}

	function loaded() {
		try {
			sessionStorage.removeItem(RELOADED);
		} catch (error) {
			// Nothing was remembered.
		}
	}

	async function readPackPlan() {
		const stats = loadStats();
		window.simWorldStored = stats;
		const response = await realFetch('index.pck.json', { cache: 'no-cache' });
		if (!response.ok && response.status !== 404) throw new Error('Game data list: HTTP ' + response.status);
		const manifest = response.ok ? await response.json() : null;
		stats.checked = true;
		if (response.status === 404) return null;
		const segments = segmentsOf(manifest);
		if (!segments || !Number.isSafeInteger(manifest.size)) throw new Error('Invalid game data list');
		let end = 0;
		for (const segment of segments) {
			if (!Number.isSafeInteger(segment.o) || !Number.isSafeInteger(segment.s) || segment.s < 0 ||
					segment.o < end || segment.o + segment.s > manifest.size) throw new Error('Invalid game data offsets');
			end = segment.o + segment.s;
		}
		stats.totalBytes = segments.reduce((sum, segment) => sum + segment.s, 0);
		stats.chunked = true;
		const cache = await openCache();
		let knownKeys = null;
		try {
			const requests = cache ? await cache.keys() : [];
			knownKeys = new Set(requests.map((request) => request.url.slice(request.url.lastIndexOf('/') + 1)));
		} catch (error) {
			// The browser can still try individual cache reads.
		}
		if (knownKeys) {
			stats.expectedFetch = segments.reduce((total, segment) => {
				return total + (segment.url && !knownKeys.has(cacheKey(segment)) ? segment.wire || segment.s : 0);
			}, 0);
		}
		return { manifest, segments, cache, knownKeys, stats };
	}

	// A cache transaction can await disk while another chunk is being hashed or copied.
	// Finish in-flight jobs before a failed attempt hands its buffer to the fallback.
	async function eachChunk(items, visit) {
		let next = 0;
		let failure;
		async function work() {
			while (!failure && next < items.length) {
				try {
					await visit(items[next++]);
				} catch (error) {
					failure = error;
				}
			}
		}
		await Promise.all(Array.from({ length: Math.min(PARALLEL, items.length) }, work));
		if (failure) throw failure;
	}

	// Exports can reorder intact models into different chunks. A player who cached
	// the preceding release can reconstruct those chunks from the art they already have.
	async function restoreUpdate(plan, contents) {
		const { manifest, segments, cache, knownKeys, stats } = plan;
		const update = manifest.upgrade;
		if (!update || !cache || !knownKeys || typeof crypto === 'undefined' || !crypto.subtle || !update.from?.length ||
				!update.from.every((hash) => knownKeys.has('index.pck.' + hash)) ||
				!stats.expectedFetch || stats.expectedFetch <= update.bytes) return false;
		const normalTransfer = stats.expectedFetch;
		function place(source, spans) {
			for (const [offset, target, length] of spans) {
				if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(target) || !Number.isSafeInteger(length) ||
						offset < 0 || target < 0 || length < 1 || offset + length > source.length ||
						target + length > contents.length) throw new Error('Invalid update range');
				contents.set(source.subarray(offset, offset + length), target);
			}
		}
		try {
			const response = await realFetch(update.file);
			if (!response.ok) return false;
			const bytes = await response.arrayBuffer();
			if (!(await matchesName(bytes, { hash: update.sha256 }))) return false;
			const recipe = JSON.parse(new TextDecoder().decode(bytes));
			if (recipe.format !== 1 || recipe.version !== manifest.version || recipe.size !== contents.length ||
					!recipe.sources.every(([key]) => knownKeys.has('index.pck.' + key))) return false;
			stats.updating = true;
			stats.expectedFetch = update.bytes;
			stats.fetched += bytes.byteLength;
			await eachChunk(recipe.sources, async ([key, size, spans]) => {
				const cached = await fromCache(cache, { url: 'index.pck.' + key, s: size });
				if (!cached) throw new Error('Previous game data was evicted');
				place(cached, spans);
				stats.kept += cached.length;
			});
			const extra = recipe.supplement;
			if (extra && extra.size) {
				const encoded = await realFetch(extra.file);
				if (!encoded.ok) throw new Error('Missing game update');
				const packed = await encoded.arrayBuffer();
				if (packed.byteLength !== extra.gz || !(await matchesName(packed, { hash: extra.sha256 }))) throw new Error('Damaged game update');
				const stream = new Response(packed).body.pipeThrough(new DecompressionStream('gzip'));
				const addition = new Uint8Array(await new Response(stream).arrayBuffer());
				if (addition.length !== extra.size) throw new Error('Incomplete game update');
				place(addition, extra.spans);
				stats.fetched += packed.byteLength;
			}
			let verified = true;
			await eachChunk(segments, async (segment) => {
				if (segment.data !== undefined) {
					const inline = await getSegment(null, segment, null, stats);
					contents.set(inline, segment.o);
					return;
				}
				const restored = contents.subarray(segment.o, segment.o + segment.s);
				if (!(await matchesName(restored, { hash: segment.raw || segment.hash }))) {
					verified = false;
					const key = cacheKey(segment);
					if (knownKeys.has(key)) await cache.delete(key);
				}
			});
			if (!verified) throw new Error('Game update did not match');
			let storageFull = false;
			await eachChunk(segments, async (segment) => {
				if (storageFull || !segment.url || knownKeys.has(cacheKey(segment))) return;
				const restored = contents.subarray(segment.o, segment.o + segment.s);
				try {
					await cache.put(cacheKey(segment), new Response(restored));
				} catch (error) {
					// The verified game can start even if the cache has no room.
					storageFull = true;
				}
			});
			stats.readyBytes = stats.totalBytes;
			return true;
		} catch (error) {
			// Incomplete or evicted old data is normal. Restart from the full manifest.
			contents.fill(0);
			stats.kept = 0;
			stats.expectedFetch = normalTransfer + stats.fetched;
			return false;
		} finally {
			stats.updating = false;
		}
	}

	// Godot accepts an ArrayBuffer directly. Fill its final offsets as chunks arrive
	// so a slow download never holds up a free worker or forces a second full-size buffer.
	async function preparePack(engine, path, pendingPlan) {
		const plan = await pendingPlan;
		if (!plan) {
			const response = await realFetch(path);
			if (!response.ok) throw new Error('Game data: HTTP ' + response.status);
			return engine.preloadFile(await response.arrayBuffer(), path);
		}
		const { manifest, segments, cache, knownKeys, stats } = plan;
		const contents = new Uint8Array(manifest.size);
		if (!(await restoreUpdate(plan, contents))) {
			await eachChunk(segments, async (segment) => {
				const bytes = await getSegment(cache, segment, knownKeys, stats);
				if (bytes.length !== segment.s) throw new Error('Incomplete game data at ' + segment.o);
				contents.set(bytes, segment.o);
				stats.readyBytes += segment.s;
			});
		}
		finishedPacks.set(contents.buffer, path);
		await engine.preloadFile(contents.buffer, path);
		stats.assembled = true;
		loaded();
		tidy(cache, segments);
	}

	window.simWorldPack = {
		// Only a fully reconstructed, verified pack can transfer its immutable bytes
		// to MEMFS. Unrelated preloaded files retain Godot's normal copy semantics.
		takeOwnership(path, buffer) {
			if (finishedPacks.get(buffer) !== path || !finishedPacks.has(buffer)) return false;
			finishedPacks.delete(buffer);
			window.simWorldStored.mountedWithoutCopy = true;
			return true;
		},
		async start(engine, config) {
			const path = config.mainPack || config.executable + '.pck';
			const plan = readPackPlan();
			const wasm = config.executable + '.wasm';
			const url = typeof document !== 'undefined' && document.baseURI ? new URL(wasm, document.baseURI).href : wasm;
			engineRequest = { path: wasm, url, plan };
			const prepare = preparePack(engine, path, plan).catch((error) => {
				giveUp(error);
				throw error;
			});
			await Promise.all([engine.init(config.executable), prepare]);
			return engine.start({ args: ['--main-pack', path].concat(config.args || []) });
		},
	};

	// Godot streams the first install straight into the compiler. Validate a copy in
	// the background before persisting it. One slot per site path bounds storage, and
	// the digest distinguishes engine changes even when two releases race to fill it.
	async function fetchEngine(input, init, request) {
		const runtime = (await request.plan)?.manifest.engine;
		if (!runtime || !/^[0-9a-f]{64}$/.test(runtime.sha256) || !Number.isSafeInteger(runtime.size) ||
				runtime.size <= 0) return realFetch(input, init);
		let cache;
		try {
			if (typeof caches !== 'undefined' && globalThis.crypto?.subtle) cache = await caches.open(ENGINE_CACHE);
			const saved = await cache?.match(request.path);
			if (saved?.headers.get('X-Sim-World-SHA256') === runtime.sha256 &&
					Number(saved.headers.get('Content-Length')) === runtime.size) return saved;
		} catch (error) {
			cache = null;
		}
		const digestBytes = runtime.sha256.match(/../g).map(hex => parseInt(hex, 16));
		const integrity = 'sha256-' + btoa(String.fromCharCode(...digestBytes));
		let response;
		try {
			response = await realFetch(input, { ...init, integrity });
		} catch (error) {
			if (error.name === 'AbortError') throw error;
		}
		// Pages may briefly serve a previous engine at the stable URL during a
		// rollout. The browser rejects the mismatched bytes before instantiation.
		if (!response?.ok) response = await realFetch(request.path + '?runtime=' + runtime.sha256, { ...init, cache: 'reload', integrity });
		if (response.ok && cache) {
			const copy = response.clone();
			(async () => {
				const bytes = await copy.arrayBuffer();
				if (bytes.byteLength !== runtime.size || !(await matchesName(bytes, { hash: runtime.sha256 }))) return;
				await cache.put(request.path, new Response(bytes, { headers: {
					'Content-Type': 'application/wasm', 'Content-Length': String(bytes.byteLength),
					'X-Sim-World-SHA256': runtime.sha256,
				} }));
			})().catch(() => {});
		}
		return response;
	}

	// An older cached export shell can still request the pack as a fetch stream.
	window.fetch = async function (input, init) {
		const url = typeof input === 'string' ? input : (input && input.url) || String(input);
		// The template calls fetch(file) with a plain URL. Leave explicit request
		// options, byte ranges and unrelated origins to native fetch.
		if (engineRequest && !init && !input?.method && (url === engineRequest.path || url === engineRequest.url)) {
			return fetchEngine(input, init, engineRequest);
		}
		if (!/(^|\/)index\.pck(\?|$)/.test(url)) return realFetch(input, init);
		let plan;
		try {
			plan = await readPackPlan();
		} catch (error) {
			giveUp(error);
			return new Promise(() => {});
		}
		if (!plan) return realFetch(input, init);
		const { manifest, segments, cache, knownKeys, stats } = plan;
		const pending = [];
		const request = (index) => {
			if (index < segments.length && !pending[index]) {
				pending[index] = getSegment(cache, segments[index], knownKeys, stats);
				// Failures are reported when the stream reaches that chunk.
				pending[index].catch(() => {});
			}
		};
		for (let index = 0; index < PARALLEL; index += 1) request(index);
		let next = 0;
		let position = 0;
		const stream = new ReadableStream({
			async pull(controller) {
				try {
					if (next >= segments.length) {
						if (position < manifest.size) controller.enqueue(new Uint8Array(manifest.size - position));
						position = manifest.size;
						controller.close();
						stats.assembled = true;
						loaded();
						tidy(cache, segments);
						return;
					}
					const segment = segments[next];
					const bytes = await pending[next];
					if (segment.o < position) throw new Error('Game data list is out of order at ' + segment.o);
					if (segment.o > position) controller.enqueue(new Uint8Array(segment.o - position));
					controller.enqueue(bytes);
					position = segment.o + segment.s;
					stats.readyBytes += bytes.length;
					pending[next] = null;
					next += 1;
					request(next + PARALLEL - 1);
				} catch (error) {
					controller.error(error);
					giveUp(error);
				}
			},
		});
		return new Response(stream, {
			status: 200,
			headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(manifest.size) },
		});
	};
})();
