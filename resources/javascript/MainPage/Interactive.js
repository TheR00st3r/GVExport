/**
 * Interactive features on top of the rendered diagram: generation bands, highlighting of lines,
 * folding of branches, relationship paths, time slider and overview map.
 *
 * Everything drawn here is HTML placed over the SVG, so none of it ends up in downloaded files.
 *
 * @type {{}}
 */
const Interactive = {
    STORAGE_KEY: 'GVE_interactive',
    HOVER_DELAY: 120, // ms, so sweeping the mouse over the diagram doesn't make it flicker
    MIN_DRAG: 10, // px the mouse can move before a click counts as dragging the diagram
    OVERVIEW_SCALE: 0.15, // Below this zoom level names can't be read, and tiles of large diagrams would become invisible

    /** Which features are switched on, remembered in the browser */
    options: {bands: false, lineage: true, timeline: false, minimap: true},
    /** Branches the user folded away, as "up:XREF" (ancestors) or "down:XREF" (descendants) */
    folds: new Set(),
    /** People and families in the diagram, see buildGraph() */
    graph: null,
    /** Map of XREF to the SVG elements showing it - people can occur more than once in combined mode */
    tiles: new Map(),
    /** SVG edges with the XREFs of the records they connect */
    edges: [],
    /** Position of each SVG node, with the people shown in it */
    nodes: [],
    bands: [],
    size: {width: 0, height: 0},
    layer: null,
    minimapBase: null,
    /** What to draw when zoomed far out, null until it is needed, see buildOverview() */
    overview: null,
    overviewFrame: null,
    stillTimer: null,
    hoverId: null,
    hoverTimer: null,
    pathFrom: null,
    showingPath: false,
    pressed: {x: 0, y: 0},

    /**
     * Run once on page load
     */
    init() {
        try {
            Object.assign(this.options, JSON.parse(localStorage.getItem(this.STORAGE_KEY)));
        } catch (e) {
            // Nothing usable stored, keep the defaults
        }

        document.querySelectorAll('#gve_toolbar [data-option]').forEach((button) => {
            button.addEventListener('click', () => this.toggleOption(button.dataset.option));
        });
        document.getElementById('gve_toolbar_toggle').addEventListener('click', (e) => {
            const open = document.getElementById('gve_toolbar').classList.toggle('gve-open');
            e.currentTarget.setAttribute('aria-expanded', open);
        });
        document.querySelector('[data-action="zoom-in"]').addEventListener('click', () => this.zoom(1.4));
        document.querySelector('[data-action="zoom-out"]').addEventListener('click', () => this.zoom(1 / 1.4));
        document.querySelector('[data-action="fit"]').addEventListener('click', () => this.fit());
        document.querySelectorAll('#gve_toolbar [data-level]').forEach((button) => {
            button.addEventListener('click', () => this.changeLevels(button.dataset.level, parseInt(button.dataset.step)));
        });
        form.addEventListener('change', () => this.updateLevels());
        document.getElementById('gve_focus_close').addEventListener('click', () => this.clearPath());
        document.getElementById('gve_year').addEventListener('input', () => this.applyTimeline());

        rendering.addEventListener('mouseover', (e) => this.hover(this.xrefAt(e.target), e.buttons));
        rendering.addEventListener('mouseleave', () => this.hover(null));
        rendering.addEventListener('focusin', (e) => {
            this.hover(this.xrefAt(e.target));
            this.showFocused(e.target);
        });
        rendering.addEventListener('focusout', () => this.hover(null));
        rendering.addEventListener('mousedown', (e) => this.pressed = {x: e.clientX, y: e.clientY}, true);
        // Capture phase, so choosing the second person doesn't also trigger the normal click action
        rendering.addEventListener('click', (e) => this.pickPathTarget(e), true);

        const minimap = document.getElementById('gve_minimap');
        const move = (e) => {
            if (e.buttons || e.type === 'pointerdown') this.moveToMinimapPosition(e);
        };
        minimap.addEventListener('pointerdown', (e) => {
            minimap.setPointerCapture(e.pointerId);
            move(e);
        });
        minimap.addEventListener('pointermove', move);
        window.addEventListener('resize', () => this.onTransform());

        this.initSections();
        this.updateOptions();
        this.updateLevels();
    },

    /**
     * Remember which sections of the options sidebar are open
     */
    initSections() {
        const key = this.STORAGE_KEY + '_sections';
        let sections = {};
        try {
            sections = JSON.parse(localStorage.getItem(key)) ?? {};
        } catch (e) {
            // Nothing usable stored, keep the defaults
        }
        document.querySelectorAll('details.gve-section').forEach((section) => {
            section.open = sections[section.id] ?? section.open;
            section.addEventListener('toggle', () => {
                sections[section.id] = section.open;
                localStorage.setItem(key, JSON.stringify(sections));
            });
        });
    },

    /**
     * Set up the interactive features for a newly rendered diagram
     *
     * @param structure description of people and families sent by the server
     */
    attach(structure) {
        this.graph = this.buildGraph(structure);
        this.clearPath();
        this.findTiles();
        this.measure();
        this.updateCounts();

        this.layer = document.createElement('div');
        this.layer.id = 'gve_layer';
        rendering.appendChild(this.layer);

        this.drawBands();
        this.drawFoldButtons();
        this.drawMinimap();
        this.overview = null;
        this.setupTimeline();
        this.updateOptions();
        this.updateLevels();
        panzoomInst.on('transform', () => this.onTransform());
        this.onTransform();
    },

    /**
     * Show how many people, families and photos are in the diagram, without the folded branches
     */
    updateCounts() {
        const counts = {
            individuals: this.countVisible(this.graph.people),
            families: this.countVisible(this.graph.families),
            photos: rendering.querySelectorAll('svg image').length,
        };
        for (const type in counts) {
            document.getElementById('gve_count_' + type).textContent = counts[type].toLocaleString(document.documentElement.lang);
        }
        document.getElementById('gve_counts').classList.add('show');
    },

    /**
     * @param {Object} records people or families by XREF
     * @returns {number} without the folded branches
     */
    countVisible(records) {
        const folded = new Set(this.formList('folded_xrefs'));
        return Object.keys(records).filter((id) => !folded.has(id)).length;
    },

    // ---------------------------------------------------------------- Family graph

    /**
     * Turn the server's list of records into something we can walk through
     *
     * @param structure
     * @returns {{}} up/down: families a person is child/partner in, generation: relative to the first starting
     * individual (parents are 1, children -1), reachedFrom: next record on the way back to the starting individual
     */
    buildGraph(structure) {
        const graph = {
            people: structure.people,
            families: structure.families,
            up: {},
            down: {},
            roots: [],
            generation: new Map(),
            reachedFrom: new Map(),
        };
        for (const xref in graph.people) {
            graph.up[xref] = [];
            graph.down[xref] = [];
        }
        for (const fid in graph.families) {
            graph.families[fid].parents.forEach((xref) => graph.down[xref].push(fid));
            graph.families[fid].children.forEach((xref) => graph.up[xref].push(fid));
        }

        const starts = this.formList('xref_list').concat(Object.keys(graph.people));
        for (const start of starts) {
            if (!graph.people[start] || graph.reachedFrom.has(start)) continue;
            graph.roots.push(start);
            graph.reachedFrom.set(start, null);
            // Generations can only be counted for people connected to the first individual
            const isMain = graph.roots.length === 1;
            if (isMain) graph.generation.set(start, 0);
            const queue = [start];
            for (let i = 0; i < queue.length; i++) {
                for (const [next, difference] of this.neighbours(graph, queue[i])) {
                    if (graph.reachedFrom.has(next)) continue;
                    graph.reachedFrom.set(next, queue[i]);
                    if (isMain) graph.generation.set(next, graph.generation.get(queue[i]) + difference);
                    queue.push(next);
                }
            }
        }
        return graph;
    },

    /**
     * Records directly connected to the provided one, with the difference in generation.
     * A family counts as the same generation as the partners in it.
     *
     * @returns {[string, number][]}
     */
    neighbours(graph, id) {
        const family = graph.families[id];
        if (family) {
            return family.parents.map((xref) => [xref, 0]).concat(family.children.map((xref) => [xref, -1]));
        }
        return graph.down[id].map((fid) => [fid, 0]).concat(graph.up[id].map((fid) => [fid, 1]));
    },

    /**
     * Whether a fold cuts the connection between two neighbouring records. Folds only cut
     * connections that lead away from the starting individual.
     */
    isCut(graph, folds, from, to) {
        if (graph.reachedFrom.get(to) !== from) return false;
        if (graph.people[from]) {
            return folds.has('up:' + from) && graph.up[from].includes(to);
        }
        return folds.has('down:' + graph.reachedFrom.get(from)) && graph.families[from].children.includes(to);
    },

    /**
     * All records no longer connected to the starting individual when the folded branches are removed
     *
     * @returns {string[]}
     */
    getHidden(graph, folds) {
        const seen = new Set(graph.roots);
        const queue = [...graph.roots];
        for (let i = 0; i < queue.length; i++) {
            for (const [next] of this.neighbours(graph, queue[i])) {
                if (!seen.has(next) && !this.isCut(graph, folds, queue[i], next)) {
                    seen.add(next);
                    queue.push(next);
                }
            }
        }
        return Object.keys(graph.people).concat(Object.keys(graph.families)).filter((id) => !seen.has(id));
    },

    /**
     * Update the form field listing records to leave out of the diagram
     *
     * @param structure
     * @returns {boolean} true if it changed, so the diagram has to be requested again
     */
    updateFolded(structure) {
        const field = document.getElementById('folded_xrefs');
        const folded = this.folds.size ? this.getHidden(this.buildGraph(structure), this.folds).join(',') : '';
        const changed = field.value !== folded;
        field.value = folded;
        return changed;
    },

    /**
     * Leave the folded branches out of the description of the diagram, as Dot::removeFoldedRecords() does for downloads
     *
     * @param {string} dot
     * @param structure
     * @returns {string}
     */
    removeFolded(dot, structure) {
        const hidden = new Set();
        this.formList('folded_xrefs').forEach((id) => {
            hidden.add(id.replaceAll(':', '_')); // In combined mode, arrows lead to a person inside the tile of a family
            hidden.add((structure.people[id] ?? structure.families[id])?.node);
        });
        if (hidden.size === 0) return dot;

        let keep = true;
        return dot.split('\n').filter((line) => {
            // Names of tiles and both ends of arrows. Other lines belong to the one before.
            const [, from, to, port] = line.match(/^([^\s:]+)(?: -> ([^\s:]+)(?::(\S+))?)? +\[/) ?? [];
            if (from) keep = !hidden.has(from) && !hidden.has(to) && !hidden.has(port);
            if (line === '}') keep = true;
            return keep;
        }).join('\n');
    },

    formList(id) {
        return document.getElementById(id).value.split(',').map((xref) => xref.trim()).filter((xref) => xref !== '');
    },

    // ---------------------------------------------------------------- Finding things in the SVG

    findTiles() {
        const svg = rendering.querySelector('svg');
        // Links inside other links lead to the same record, so don't stop twice when moving with the tab key
        svg.querySelectorAll('a a').forEach((link) => link.setAttribute('tabindex', '-1'));
        const {people, families} = this.graph;
        const nodeNames = new Map();
        const ports = new Map();
        for (const xref in people) {
            if (people[xref].node) nodeNames.set(people[xref].node, xref);
            ports.set(xref.replaceAll(':', '_'), xref);
        }
        for (const fid in families) nodeNames.set(families[fid].node, fid);

        this.tiles = new Map();
        this.nodes = [];
        const addTile = (id, element) => {
            element.toggleAttribute('data-gve-tile', true);
            this.tiles.set(id, (this.tiles.get(id) ?? []).concat(element));
        };
        svg.querySelectorAll('g.node').forEach((element) => {
            const id = nodeNames.get(element.querySelector('title').textContent);
            if (!id) return;
            if (people[id]) {
                addTile(id, element);
                this.nodes.push({element: element, people: [id]});
            } else if (families[id].parents.length && [...element.querySelectorAll('a')].some((a) => people[this.xrefAt(a)])) {
                // Combined diagram, the node holds a couple
                element.querySelectorAll('a').forEach((a) => {
                    const xref = this.xrefAt(a);
                    if (xref && !a.parentElement.closest('a')) addTile(xref, a.parentElement);
                });
                this.nodes.push({element: element, people: families[id].parents});
            } else {
                addTile(id, element);
            }
        });

        this.edges = [];
        svg.querySelectorAll('g.edge').forEach((element) => {
            const [from, to] = element.querySelector('title').textContent.split('->');
            // In combined diagrams the edge points at one person in the couple, named after the colon
            const [node, port] = (to ?? '').split(':');
            this.edges.push({element: element, from: nodeNames.get(from.split(':')[0]), to: ports.get(port) ?? nodeNames.get(node)});
        });
    },

    /**
     * XREF of the person or family at the given element, null if there is none
     */
    xrefAt(element) {
        const link = element.closest?.('#rendering a');
        const xref = link ? Data.url.getXrefFromUrl(link.getAttribute('xlink:href')) : '';
        return this.graph && (this.graph.people[xref] || this.graph.families[xref]) ? xref : null;
    },

    /**
     * Read all positions in one go, relative to the diagram at zoom level 1
     */
    measure() {
        const svg = rendering.querySelector('svg');
        const origin = svg.getBoundingClientRect();
        // Not the zoom level panzoom returns, because it is only applied in the next frame
        const scale = origin.width / parseFloat(getComputedStyle(svg).width);
        const box = (element) => {
            const rect = element.getBoundingClientRect();
            return {
                x: (rect.left - origin.left) / scale,
                y: (rect.top - origin.top) / scale,
                width: rect.width / scale,
                height: rect.height / scale,
            };
        };
        this.size = {width: origin.width / scale, height: origin.height / scale};
        this.nodes.forEach((node) => node.box = box(node.element));
        this.boxes = new Map();
        for (const xref in this.graph.people) {
            if (this.tiles.has(xref)) this.boxes.set(xref, box(this.tiles.get(xref)[0]));
        }
    },

    /**
     * Keep our additions in line with the diagram when it is moved or zoomed
     */
    onTransform() {
        if (!this.layer?.isConnected) return;
        const {x, y, scale} = panzoomInst.getTransform();
        this.layer.style.transform = `matrix(${scale}, 0, 0, ${scale}, ${x}, ${y})`;
        // Used to keep buttons big enough for fingers when zoomed out
        this.layer.style.setProperty('--gve-grow', Math.min(Math.max(1 / scale, 1), 2).toString());
        this.moveBandLabels(x, y, scale);
        this.updateMinimap(x, y, scale);
        this.updateOverview();
        // Moves the finished picture, drawing thousands of tiles again each time is slow
        rendering.classList.add('gve-moving');
        clearTimeout(this.stillTimer);
        this.stillTimer = setTimeout(() => {
            rendering.classList.remove('gve-moving');
            this.loadPhotos();
        }, 150);
    },

    /**
     * Load the photos in and near the view. There can be hundreds of them in large diagrams.
     */
    loadPhotos() {
        const MIN_SIZE = 6; // px
        if (rendering.classList.contains('gve-far')) return;
        const view = rendering.getBoundingClientRect();
        rendering.querySelectorAll('svg image[data-href]').forEach((image) => {
            const box = image.getBoundingClientRect();
            const isNear = box.right > view.left - view.width / 2 && box.left < view.right + view.width / 2
                && box.bottom > view.top - view.height / 2 && box.top < view.bottom + view.height / 2;
            if (isNear && box.width >= MIN_SIZE) this.loadPhoto(image);
        });
    },

    loadPhoto(image) {
        image.setAttributeNS('http://www.w3.org/1999/xlink', 'xlink:href', image.dataset.href);
        image.removeAttribute('data-href');
    },

    // ---------------------------------------------------------------- Moving the view

    zoom(factor) {
        if (!rendering.querySelector('svg')) return;
        panzoomInst.smoothZoom(rendering.offsetWidth / 2, rendering.offsetHeight / 2, factor);
    },

    /**
     * Show the whole diagram
     */
    fit() {
        if (!rendering.querySelector('svg')) return;
        const MARGIN = 20;
        const LEFT = 55; // Space for the buttons
        const [width, height] = [rendering.offsetWidth - LEFT - MARGIN, rendering.offsetHeight - 2 * MARGIN];
        const scale = Math.min(width / this.size.width, height / this.size.height, 1);
        panzoomInst.zoomAbs(0, 0, scale);
        panzoomInst.moveTo(LEFT + (width - this.size.width * scale) / 2, MARGIN + (height - this.size.height * scale) / 2);
    },

    /**
     * Move the diagram if something outside the view was reached with the keyboard
     */
    showFocused(element) {
        if (!element.matches(':focus-visible')) return;
        // Browsers try to scroll to it, but the diagram is moved in a different way
        rendering.scrollTo(0, 0);
        if (element === rendering) return;
        const view = rendering.getBoundingClientRect();
        const rect = element.getBoundingClientRect();
        if (rect.left >= view.left && rect.right <= view.right && rect.top >= view.top && rect.bottom <= view.bottom) return;
        panzoomInst.moveBy((view.left + view.right - rect.left - rect.right) / 2, (view.top + view.bottom - rect.top - rect.bottom) / 2);
    },

    // ---------------------------------------------------------------- Toolbar

    toggleOption(option) {
        this.options[option] = !this.options[option];
        localStorage.setItem(this.STORAGE_KEY, JSON.stringify(this.options));
        this.updateOptions();
        if (option === 'lineage') this.highlight(null);
        this.onTransform();
    },

    updateOptions() {
        document.querySelectorAll('#gve_toolbar [data-option]').forEach((button) => {
            button.setAttribute('aria-pressed', this.options[button.dataset.option]);
        });
        const container = document.getElementById('render-container');
        for (const option in this.options) {
            container.classList.toggle('gve-show-' + option, this.options[option]);
        }
        this.applyTimeline();
    },

    /**
     * @param type "ancestor" or "descendant"
     * @returns {{checkbox: HTMLInputElement, input: HTMLInputElement, level: number}}
     */
    getLevels(type) {
        const checkbox = document.getElementById(`include_${type}s`);
        const input = document.getElementById(`${type}_levels`);
        return {checkbox: checkbox, input: input, level: checkbox.checked ? parseInt(input.value) || 0 : 0};
    },

    changeLevels(type, step) {
        const {checkbox, input, level} = this.getLevels(type);
        input.value = Math.min(Math.max(level + step, 0), parseInt(input.max));
        checkbox.checked = true;
        this.updateLevels();
        // Keep the starting individual where it is, so the diagram grows around it
        Form.handleFormChange(this.graph?.roots[0] ?? null);
    },

    updateLevels() {
        ['ancestor', 'descendant'].forEach((type) => {
            const {input, level} = this.getLevels(type);
            document.getElementById(`gve_${type}_level`).textContent = level;
            document.querySelectorAll(`#gve_toolbar [data-level="${type}"]`).forEach((button) => {
                const atLimit = button.dataset.step === '1' ? level >= parseInt(input.max) : level <= 0;
                button.disabled = input.disabled || atLimit;
            });
        });
    },

    // ---------------------------------------------------------------- Generation bands

    /**
     * Name of a generation relative to the starting individual
     */
    generationName(generation) {
        const names = {
            '0': 'Starting generation',
            '1': 'Parents',
            '2': 'Grandparents',
            '3': 'Great-grandparents',
            '-1': 'Children',
            '-2': 'Grandchildren',
            '-3': 'Great-grandchildren',
        };
        if (names[generation]) return TRANSLATE[names[generation]];
        return TRANSLATE[generation > 0 ? 'Ancestors, generation %s' : 'Descendants, generation %s'].replace('%s', Math.abs(generation).toString());
    },

    /** Direction in which the diagram grows: TB, BT, LR or RL */
    getDirection() {
        return document.getElementById('graph_dir').value;
    },

    drawBands() {
        const horizontal = ['LR', 'RL'].includes(this.getDirection());
        const start = (box) => horizontal ? box.x : box.y;
        const end = (box) => horizontal ? box.x + box.width : box.y + box.height;
        const middle = (box) => (start(box) + end(box)) / 2;
        const TOLERANCE = 6;

        // Graphviz centres everything belonging to the same row (or column) on one line
        const rows = [];
        [...this.nodes].sort((a, b) => middle(a.box) - middle(b.box)).forEach((node) => {
            let row = rows[rows.length - 1];
            if (!row || middle(node.box) - row.middle > TOLERANCE) {
                row = {middle: middle(node.box), start: Infinity, end: -Infinity, counts: new Map()};
                rows.push(row);
            }
            row.start = Math.min(row.start, start(node.box));
            row.end = Math.max(row.end, end(node.box));
            node.people.forEach((xref) => {
                const generation = this.graph.generation.get(xref);
                if (generation !== undefined) row.counts.set(generation, (row.counts.get(generation) ?? 0) + 1);
            });
        });

        // When cousins marry, a row can hold more than one generation. Name it after the most common one.
        this.bands = [];
        rows.forEach((row) => {
            const [generation] = [...row.counts].sort((a, b) => b[1] - a[1] || Math.abs(a[0]) - Math.abs(b[0]))[0] ?? [null];
            const previous = this.bands[this.bands.length - 1];
            if (previous && previous.generation === generation) {
                previous.end = row.end;
            } else {
                this.bands.push({generation: generation, start: row.start, end: row.end});
            }
        });
        for (let i = 1; i < this.bands.length; i++) {
            const border = (this.bands[i - 1].end + this.bands[i].start) / 2;
            this.bands[i - 1].end = border;
            this.bands[i].start = border;
        }

        const labels = document.getElementById('gve_band_labels');
        labels.innerHTML = '';
        labels.classList.toggle('gve-horizontal', horizontal);
        this.bands = this.bands.filter((band) => band.generation !== null);
        this.bands.forEach((band) => {
            const element = document.createElement('div');
            element.className = 'gve-band' + (band.generation === 0 ? ' gve-band-main' : band.generation % 2 ? ' gve-band-odd' : '');
            element.style[horizontal ? 'left' : 'top'] = band.start + 'px';
            element.style[horizontal ? 'width' : 'height'] = (band.end - band.start) + 'px';
            // Reach beyond the diagram, so bands fill the view
            element.style[horizontal ? 'top' : 'left'] = '-10000px';
            element.style[horizontal ? 'height' : 'width'] = (20000 + (horizontal ? this.size.height : this.size.width)) + 'px';
            this.layer.appendChild(element);

            band.label = document.createElement('span');
            band.label.textContent = this.generationName(band.generation);
            labels.appendChild(band.label);
        });
    },

    /**
     * Labels stay at the edge of the view, however far the diagram is moved
     */
    moveBandLabels(x, y, scale) {
        if (!this.options.bands) return;
        const horizontal = ['LR', 'RL'].includes(this.getDirection());
        const limit = horizontal ? rendering.offsetWidth : rendering.offsetHeight;
        this.bands.forEach((band) => {
            const start = Math.max(band.start * scale + (horizontal ? x : y), 0);
            const end = Math.min(band.end * scale + (horizontal ? x : y), limit);
            band.label.hidden = end - start < 20;
            band.label.style[horizontal ? 'left' : 'top'] = (start + end) / 2 + 'px';
        });
    },

    // ---------------------------------------------------------------- Highlighting

    hover(id, buttons = 0) {
        if (buttons || id === this.hoverId) return;
        this.hoverId = id;
        clearTimeout(this.hoverTimer);
        if (!this.options.lineage || this.showingPath) return;
        this.hoverTimer = setTimeout(() => {
            if (!this.showingPath) this.highlight(id ? this.getLineage(id) : null);
        }, this.HOVER_DELAY);
    },

    /**
     * The record with all its ancestors and descendants
     *
     * @returns {Set<string>}
     */
    getLineage(id) {
        const {families, up, down} = this.graph;
        const lineage = new Set([id]);
        const follow = (start, familiesOf, membersOf) => {
            const queue = [...start];
            for (let i = 0; i < queue.length; i++) {
                lineage.add(queue[i]);
                familiesOf[queue[i]].forEach((fid) => {
                    if (families[fid][membersOf].length === 0) return;
                    lineage.add(fid);
                    families[fid][membersOf].forEach((xref) => {
                        if (!queue.includes(xref)) queue.push(xref);
                    });
                });
            }
        };
        follow(families[id]?.parents ?? [id], up, 'parents');
        follow(families[id]?.children ?? [id], down, 'children');
        return lineage;
    },

    /**
     * Fade everything except the provided records
     *
     * @param {Set<string>|null} ids null to show everything normally
     */
    highlight(ids) {
        this.updateOverview();
        rendering.classList.toggle('gve-focus', ids !== null);
        if (ids === null) return;
        this.tiles.forEach((elements, id) => {
            elements.forEach((element) => element.toggleAttribute('data-gve-lit', ids.has(id)));
        });
        this.edges.forEach((edge) => edge.element.toggleAttribute('data-gve-lit', ids.has(edge.from) && ids.has(edge.to)));
    },

    // ---------------------------------------------------------------- Relationship between two people

    startPath(xref) {
        this.pathFrom = xref;
        this.showingPath = true;
        this.highlight(new Set([xref]));
        this.showFocusBar(TRANSLATE['Click a second person to show how they are connected to %s'].replace('%s', () => this.graph.people[xref].name));
    },

    pickPathTarget(e) {
        const id = this.xrefAt(e.target);
        if (this.pathFrom === null || id === null) return;
        e.preventDefault();
        e.stopPropagation();
        if (e.detail !== 0 && Data.getDistance(this.pressed.x, this.pressed.y, e.clientX, e.clientY) >= this.MIN_DRAG) return;
        if (!this.graph.people[id] || id === this.pathFrom) return;

        const path = this.findPath(this.pathFrom, id);
        this.pathFrom = null;
        if (path === null) {
            this.clearPath();
            UI.showToast(TRANSLATE['No connection between these people in this diagram']);
            return;
        }
        this.highlight(new Set(path));
        this.showFocusBar(path.filter((step) => this.graph.people[step]).map((xref) => this.graph.people[xref].name).join(' → '));
    },

    /**
     * Find how two people are connected. The closest common ancestor is preferred
     * over a shorter connection by marriage.
     *
     * @returns {string[]|null} XREFs of people and families on the way, null if there is no connection
     */
    findPath(from, to) {
        const graph = this.graph;
        const search = (start, getNext) => {
            const previous = new Map([[start, null]]);
            const queue = [start];
            for (let i = 0; i < queue.length; i++) {
                getNext(queue[i]).forEach((next) => {
                    if (previous.has(next)) return;
                    previous.set(next, queue[i]);
                    queue.push(next);
                });
            }
            return previous;
        };
        const trace = (previous, id) => {
            const path = [];
            for (let step = id; step !== null; step = previous.get(step)) path.push(step);
            return path;
        };

        const ancestors = (id) => graph.people[id] ? graph.up[id] : graph.families[id].parents;
        const fromAncestors = search(from, ancestors);
        const toAncestors = search(to, ancestors);
        let best = null;
        fromAncestors.forEach((_, id) => {
            if (!graph.people[id] || !toAncestors.has(id)) return;
            const path = trace(fromAncestors, id).reverse().concat(trace(toAncestors, id).slice(1));
            if (best === null || path.length < best.length) best = path;
        });
        if (best !== null) return best;

        const connections = search(from, (id) => this.neighbours(graph, id).map(([next]) => next));
        return connections.has(to) ? trace(connections, to).reverse() : null;
    },

    clearPath() {
        this.pathFrom = null;
        this.showingPath = false;
        this.hoverId = null;
        clearTimeout(this.hoverTimer);
        this.highlight(null);
        document.getElementById('gve_focus_bar').hidden = true;
    },

    showFocusBar(text) {
        document.getElementById('gve_focus_text').textContent = text;
        document.getElementById('gve_focus_bar').hidden = false;
    },

    // ---------------------------------------------------------------- Folding and unfolding branches

    drawFoldButtons() {
        const {people, families, up, down, reachedFrom} = this.graph;
        const sides = {TB: ['top', 'bottom'], BT: ['bottom', 'top'], LR: ['left', 'right'], RL: ['right', 'left']};
        const [upSide, downSide] = sides[this.getDirection()] ?? sides.TB;
        const starts = this.formList('xref_list');
        const stops = this.formList('stop_xref_list');
        const cartUsed = document.getElementById('xref_list').disabled;

        this.boxes.forEach((box, xref) => {
            // Adding a person to the starting individuals only helps if it brings in more relatives
            const canAdd = !cartUsed && !starts.includes(xref) && !stops.includes(xref);
            const leadsAway = (fid) => reachedFrom.get(fid) === xref;

            if (this.folds.has('up:' + xref) || up[xref].some(leadsAway)) {
                this.addFoldButton(box, upSide, 'up', xref);
            } else if (people[xref].more_up && canAdd && this.getLevels('ancestor').level > 0) {
                this.addMoreButton(box, upSide, 'Show more ancestors', xref);
            }
            if (this.folds.has('down:' + xref) || down[xref].some((fid) => leadsAway(fid) && families[fid].children.some((child) => reachedFrom.get(child) === fid))) {
                this.addFoldButton(box, downSide, 'down', xref);
            } else if (people[xref].more_down && canAdd && this.getLevels('descendant').level > 0) {
                this.addMoreButton(box, downSide, 'Show more descendants', xref);
            }
        });
    },

    addFoldButton(box, side, direction, xref) {
        const fold = direction + ':' + xref;
        const branch = this.getHiddenPeopleCount(fold);
        if (this.folds.has(fold)) {
            this.addTileButton(box, side, '+' + branch, 'Unfold branch', xref, () => this.toggleFold(fold, xref));
        } else {
            this.addTileButton(box, side, '−', 'Fold branch', xref, () => this.toggleFold(fold, xref));
        }
    },

    addMoreButton(box, side, title, xref) {
        this.addTileButton(box, side, '+', title, xref, () => {
            Form.indiList.addIndiToList(xref);
            Form.updateKeepingPosition(xref);
        });
    },

    addTileButton(box, side, text, title, xref, callback) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'gve-fold' + (text === '−' ? ' gve-fold-open' : '');
        button.textContent = text;
        button.title = TRANSLATE[title];
        button.setAttribute('aria-label', TRANSLATE[title] + ': ' + this.graph.people[xref].name);
        button.style.left = box.x + (side === 'left' ? 0 : side === 'right' ? box.width : box.width / 2) + 'px';
        button.style.top = box.y + (side === 'top' ? 0 : side === 'bottom' ? box.height : box.height / 2) + 'px';
        button.addEventListener('click', callback);
        // Quick clicks on buttons shouldn't zoom the diagram
        button.addEventListener('dblclick', (e) => e.stopPropagation());
        this.layer.appendChild(button);
    },

    /**
     * How many people the provided fold hides on its own, only calculated for active folds
     */
    getHiddenPeopleCount(fold) {
        if (!this.folds.has(fold)) return 0;
        return this.getHidden(this.graph, new Set([fold])).filter((id) => this.graph.people[id]).length;
    },

    toggleFold(fold, xref) {
        if (this.folds.has(fold)) {
            this.folds.delete(fold);
        } else {
            this.folds.add(fold);
        }
        if (this.updateFolded(this.graph)) {
            Form.updateKeepingPosition(xref);
        } else if (this.folds.delete(fold)) {
            UI.showToast(TRANSLATE['This branch is also connected in another way and cannot be folded']);
        }
    },

    // ---------------------------------------------------------------- Time slider

    setupTimeline() {
        const currentYear = new Date().getFullYear();
        const years = Object.values(this.graph.people).flatMap((person) => {
            const alive = person.birth && !person.death;
            return [person.birth, person.death, alive ? currentYear : null];
        }).filter((year) => year).map((year) => Math.min(year, currentYear));

        document.querySelector('#gve_toolbar [data-option="timeline"]').disabled = years.length === 0;
        document.getElementById('gve_timeline').hidden = years.length === 0;
        if (years.length === 0) return;

        const slider = document.getElementById('gve_year');
        const year = slider.dataset.used ? slider.value : currentYear;
        slider.min = years.reduce((a, b) => Math.min(a, b));
        slider.max = years.reduce((a, b) => Math.max(a, b));
        slider.value = year;
        slider.dataset.used = 'true';
    },

    /**
     * Fade people who weren't alive in the chosen year
     */
    applyTimeline() {
        if (!this.graph || !this.options.timeline) return;
        const year = parseInt(document.getElementById('gve_year').value);
        let alive = 0;
        this.boxes.forEach((_, xref) => {
            const {birth, death} = this.graph.people[xref];
            const out = (birth && year < birth) || (death && year > death);
            const unsure = !out && !birth;
            if (!out && !unsure) alive++;
            this.tiles.get(xref).forEach((element) => {
                element.toggleAttribute('data-gve-out', !!out);
                element.toggleAttribute('data-gve-unsure', unsure);
            });
        });
        this.updateOverview();
        document.getElementById('gve_year_text').textContent = TRANSLATE['%s: %s people alive'].replace('%s', year.toString()).replace('%s', alive.toString());
    },

    // ---------------------------------------------------------------- Overview map

    drawMinimap() {
        const canvas = document.getElementById('gve_minimap');
        const MAX_WIDTH = document.getElementById('gve_minimap').closest('.gve-small') ? 150 : 200;
        const MAX_HEIGHT = 140;
        this.minimapScale = Math.min(MAX_WIDTH / this.size.width, MAX_HEIGHT / this.size.height);
        canvas.width = Math.max(this.size.width * this.minimapScale, 20);
        canvas.height = Math.max(this.size.height * this.minimapScale, 20);

        // Tiles don't change while moving around, so only draw them once
        this.minimapBase = document.createElement('canvas');
        this.minimapBase.width = canvas.width;
        this.minimapBase.height = canvas.height;
        const context = this.minimapBase.getContext('2d');
        this.nodes.forEach(({box, people}) => {
            context.fillStyle = people.includes(this.graph.roots[0]) ? '#d9480f' : '#6c757d';
            context.fillRect(box.x * this.minimapScale, box.y * this.minimapScale, Math.max(box.width * this.minimapScale, 2), Math.max(box.height * this.minimapScale, 2));
        });
    },

    /**
     * Prepare the simple drawing shown instead of the diagram when zoomed far out
     */
    buildOverview() {
        const svg = rendering.querySelector('svg');
        // Lines are drawn straight, from the first to the last point Graphviz calculated
        const [scale, , , x, y] = svg.querySelector('.graph').getAttribute('transform').match(/-?[\d.]+(?=[ )])/g).map(Number);
        const factor = scale * this.size.width / svg.viewBox.baseVal.width;
        const edges = this.edges.map(({element}) => {
            const points = element.querySelector('path')?.getAttribute('d').match(/-?[\d.]+/g).map(Number);
            return {element: element, line: points && [points[0], points[1], points.at(-2), points.at(-1)].map((value, i) => (value + (i % 2 ? y : x)) * factor)};
        }).filter(({line}) => line);
        const tiles = this.nodes.map(({element, people, box}) => {
            const colour = [...element.querySelectorAll('polygon, path')].map((shape) => shape.getAttribute('fill')).find((fill) => !['none', 'transparent', '#ffffff', 'white', null].includes(fill));
            return {element: this.tiles.get(people.find((xref) => this.tiles.has(xref)))?.[0] ?? element, box: box, colour: colour ?? '#6c757d', main: people.includes(this.graph.roots[0])};
        });
        return {edges: edges, tiles: tiles, labels: new Map()};
    },

    /**
     * The most common surname of each part of the diagram. Names of large groups come first, and get the place if there is
     * not enough space for all. The result is the same while moving around, and for similar zoom levels.
     *
     * @returns {{text: string, x: number, y: number}[]}
     */
    getSurnameLabels(scale) {
        const level = Math.round(Math.log2(scale) * 2) / 2;
        if (this.overview.labels.has(level)) return this.overview.labels.get(level);

        const MIN_PEOPLE = 3;
        const [width, height] = [130, 44].map((size) => size / 2 ** level);
        const areas = new Map();
        this.nodes.forEach(({box, people}) => {
            const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
            const area = Math.floor(x / width) + ',' + Math.floor(y / height);
            people.forEach((xref) => {
                const surname = this.graph.people[xref].surname;
                if (!surname) return;
                if (!areas.has(area)) areas.set(area, new Map());
                const group = areas.get(area).get(surname) ?? {text: surname, count: 0, x: 0, y: 0};
                areas.get(area).set(surname, {text: surname, count: group.count + 1, x: group.x + x, y: group.y + y});
            });
        });

        const labels = [];
        [...areas.values()].map((groups) => [...groups.values()].reduce((a, b) => b.count > a.count ? b : a))
            .filter((group) => group.count >= MIN_PEOPLE)
            .sort((a, b) => b.count - a.count)
            .forEach(({text, count, x, y}) => {
                const label = {text: text, x: x / count, y: y / count};
                // The same name once more only if it is further away
                const isFree = (other) => Math.abs(other.x - label.x) > width * (other.text === text ? 2 : 1) || Math.abs(other.y - label.y) > height * (other.text === text ? 3 : 0.6);
                if (labels.every(isFree)) labels.push(label);
            });
        this.overview.labels.set(level, labels);
        return labels;
    },

    /**
     * Draw again in the next frame, as several things can change at once
     */
    updateOverview() {
        cancelAnimationFrame(this.overviewFrame);
        this.overviewFrame = requestAnimationFrame(() => this.drawOverview());
    },

    drawOverview() {
        const canvas = document.getElementById('gve_overview');
        const svg = rendering.querySelector('svg');
        const {x, y, scale} = svg && this.layer?.isConnected ? panzoomInst.getTransform() : {scale: 1};
        const show = scale < this.OVERVIEW_SCALE;
        canvas.hidden = !show;
        rendering.classList.toggle('gve-far', show);
        if (!show) return;

        this.overview ??= this.buildOverview();
        const MIN_SIZE = 3; // px
        const ratio = window.devicePixelRatio;
        const [width, height] = [rendering.offsetWidth, rendering.offsetHeight];
        canvas.width = width * ratio;
        canvas.height = height * ratio;
        const context = canvas.getContext('2d');
        context.scale(ratio, ratio);
        const focus = rendering.classList.contains('gve-focus');
        const faded = (element) => (focus && !element.hasAttribute('data-gve-lit')) || (this.options.timeline && element.hasAttribute('data-gve-out'));

        for (const fade of [true, false]) {
            context.globalAlpha = fade ? 0.15 : 1;
            context.beginPath();
            this.overview.edges.forEach(({element, line}) => {
                if (faded(element) !== fade) return;
                context.moveTo(line[0] * scale + x, line[1] * scale + y);
                context.lineTo(line[2] * scale + x, line[3] * scale + y);
            });
            context.strokeStyle = focus && !fade ? '#d9480f' : '#94a3b8';
            context.lineWidth = focus && !fade ? 1.5 : 0.5;
            context.stroke();
            this.overview.tiles.forEach(({element, box, colour, main}) => {
                if (faded(element) !== fade) return;
                const size = main ? 3 * MIN_SIZE : MIN_SIZE;
                const [w, h] = [Math.max(box.width * scale, size), Math.max(box.height * scale, size)];
                context.fillStyle = main ? '#d9480f' : colour;
                context.fillRect((box.x + box.width / 2) * scale + x - w / 2, (box.y + box.height / 2) * scale + y - h / 2, w, h);
            });
        }

        if (focus) return; // Names would cover the path
        const style = getComputedStyle(canvas);
        context.font = '600 12px ' + style.fontFamily;
        context.textAlign = 'center';
        context.textBaseline = 'middle';
        context.lineJoin = 'round';
        context.lineWidth = 4;
        context.strokeStyle = style.getPropertyValue('--bs-body-bg');
        context.fillStyle = style.color;
        this.getSurnameLabels(scale).forEach((label) => {
            const position = [label.x * scale + x, label.y * scale + y];
            context.strokeText(label.text, ...position);
            context.fillText(label.text, ...position);
        });
    },

    updateMinimap(x, y, scale) {
        const canvas = document.getElementById('gve_minimap');
        const view = {x: -x / scale, y: -y / scale, width: rendering.offsetWidth / scale, height: rendering.offsetHeight / scale};
        const allVisible = view.x <= 0 && view.y <= 0 && view.x + view.width >= this.size.width && view.y + view.height >= this.size.height;
        canvas.hidden = allVisible;
        if (allVisible || !this.options.minimap) return;

        const context = canvas.getContext('2d');
        context.clearRect(0, 0, canvas.width, canvas.height);
        context.drawImage(this.minimapBase, 0, 0);
        context.strokeStyle = '#0d6efd';
        context.lineWidth = 2;
        context.fillStyle = 'rgba(13, 110, 253, 0.12)';
        const area = [view.x, view.y, view.width, view.height].map((value) => value * this.minimapScale);
        context.fillRect(...area);
        context.strokeRect(...area);
    },

    moveToMinimapPosition(e) {
        const rect = e.currentTarget.getBoundingClientRect();
        const scale = panzoomInst.getTransform().scale;
        panzoomInst.moveTo(
            rendering.offsetWidth / 2 - (e.clientX - rect.left) / this.minimapScale * scale,
            rendering.offsetHeight / 2 - (e.clientY - rect.top) / this.minimapScale * scale
        );
    },
};
