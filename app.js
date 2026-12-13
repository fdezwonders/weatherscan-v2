const express = require('express');
const path = require('path');
const { createProxyMiddleware } = require('http-proxy-middleware');
const { createHereClient } = require('./here');
const getHere = createHereClient(path.join(__dirname, '.cache', 'here'));
const app = express();
const port = 3000;

app.use(express.static(path.join(__dirname, 'main')));

// Serve only the browser bundles, keeping the rest of node_modules private.
const browserAssets = {
    'mapbox-gl.js': 'mapbox-gl/dist/mapbox-gl.js',
    'mapbox-gl.css': 'mapbox-gl/dist/mapbox-gl.css',
    'jquery.min.js': 'jquery/dist/jquery.min.js',
    'jquery.jplayer.min.js': 'jplayer/dist/jplayer/jquery.jplayer.min.js',
    'jquery.marquee.min.js': 'jquery.marquee/jquery.marquee.min.js',
    'date-fns.min.js': 'date-fns/cdn.min.js',
};
for (const [name, file] of Object.entries(browserAssets)) {
    app.get('/vendor/' + name, (req, res) => res.sendFile(path.join(__dirname, 'node_modules', file)));
}

app.post('/api/here/:service', express.json({ limit: '4kb' }), async (req, res) => {
    try {
        res.json(await getHere(req.params.service, req.body));
    } catch {
        res.status(503).json({ error: 'Traffic data unavailable until next refresh' });
    }
});

app.get('/airports', async (req, res) => {
    try {
        const response = await fetch('https://nasstatus.faa.gov/api/airport-events');
        const airportData = await response.json();
        res.json(airportData);
    } catch (error) {
        res.status(500).json({ error: 'Failed to fetch airport data' });
    }
})

app.use('/surf', createProxyMiddleware({
    target: 'https://www.ndbc.noaa.gov/data/latest_obs',
    changeOrigin: true,
    pathRewrite: {'^/latest_obs': '/surf/'},
}));
app.use('/coastalwaters', createProxyMiddleware({
    target: 'https://api.weather.gov/products/types/CWF/locations',
    changeOrigin: true,
    pathRewrite: {'^/locations': '/coastalwaters/'}
}));
app.use('/cwf', createProxyMiddleware({
    target: 'https://api.weather.gov/products',
    changeOrigin: true,
    pathRewrite: {'^/products':'/cwf/'}
}));

if (require.main === module) {
    app.listen(port, '0.0.0.0', () => {
        console.log("Weatherscan V2 by Mist Weather Media");
        console.log(`Main serving on http://127.0.0.1:${port}`);
    });
}

module.exports = app;
