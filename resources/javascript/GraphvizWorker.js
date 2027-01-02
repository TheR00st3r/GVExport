/**
 * Places the tiles of the diagram with Graphviz. This runs in the background, because it takes
 * several seconds for thousands of people and the page could not be used in the meantime.
 */
importScripts(decodeURIComponent(self.location.hash.slice(1))); // viz-standalone.js

const graphviz = Viz.instance();

self.onmessage = async ({data: {dot, images}}) => {
    try {
        self.postMessage({svg: (await graphviz).renderString(dot, {format: 'svg', images: images})});
    } catch (e) {
        self.postMessage({error: e.message});
    }
};
