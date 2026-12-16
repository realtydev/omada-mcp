'use strict';
const app = document.getElementById('app');
const ns = 'http://www.w3.org/2000/svg';
const paths = {
    mark: 'M3 13a8 8 0 1 0 8-8M3 7h5V2M9 13l3 3 8-11',
    devices: 'M3 4h18v12H3zM8 20h8M12 16v4',
    clients: 'M15 20v-2a5 5 0 0 0-5-5H7a5 5 0 0 0-5 5v2M12 7a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0M16 4a3 3 0 0 1 0 6M18 14q4 1 4 6',
    wifi: 'M2 8q10-9 20 0M5.5 12q6.5-6 13 0M9 16q3-3 6 0M12 20h.01',
    alert: 'M12 8v5m0 3h.01M10 4q2-3 4 0l8 14q1 3-2 3H4q-3 0-2-3z',
    gateway: 'M2 12h20M12 2a10 10 0 1 1 0 20 10 10 0 1 1 0-20M12 2q-9 10 0 20 9-10 0-20',
    switch: 'M2 7h20v10H2zM6 11v2m4-2v2m4-2v2m4-2v2',
    info: 'M12 11v5m0-9h.01M12 2a10 10 0 1 1 0 20 10 10 0 1 1 0-20',
};
function svg(parent, tag, attrs) {
    const element = document.createElementNS(ns, tag);
    for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, value);
    parent.append(element);
    return element;
}
function icon(box, name) {
    const el = svg(box, 'svg', { class: 'icon', viewBox: '0 0 24 24', 'aria-hidden': true });
    svg(el, 'path', { d: paths[name] ?? paths.devices });
}
function add(parent, tag, text, style) {
    const el = document.createElement(tag);
    if (text !== undefined) el.textContent = text;
    if (style) el.className = style;
    parent.append(el);
    return el;
}
const show = (v) => v ?? '—';
const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const bandName = (band) => ({ '2g': '2.4 GHz', '5g': '5 GHz', '5g2': '5 GHz · 2', '6g': '6 GHz' })[band] ?? band;
const metric = (v, unit) => (Number.isFinite(v) ? number.format(v) + unit : '—');
const date = (v) => new Date(v < 1e12 ? v * 1000 : v);
const time = (v) => (Number.isFinite(v) ? date(v).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : 'Time unknown');
const clock = (v) => date(v).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
let sequence = 0;
function render(d, demo = false) {
    app.replaceChildren();
    const head = add(app, 'header'),
        title = add(head, 'div');
    const brand = add(title, 'div', undefined, 'brand');
    icon(brand, 'mark');
    add(brand, 'span', 'Omada MCP');
    if (demo) add(brand, 'small', 'Demo');
    add(title, 'h1', 'Network overview');
    const meta = add(head, 'div', undefined, 'meta');
    add(meta, 'span', d.collectionComplete ? 'Snapshot complete' : 'Partial snapshot', 'status' + (d.collectionComplete ? '' : ' warn'));
    const scope = add(meta, 'span');
    add(scope, 'bdi', d.siteId);
    scope.append(' · ' + time(d.capturedAt));
    if (d.gaps.length) {
        const names = {
            wifi: d.unavailableRfScans
                ? `Wi-Fi (RF scans unavailable for ${d.unavailableRfScans} ${d.unavailableRfScans === 1 ? 'AP' : 'APs'})`
                : 'Wi-Fi',
            wan: 'WAN',
            switchPorts: 'switch ports',
            nativeHealth: d.healthScoresUnavailable ? 'controller health scores unavailable' : 'controller health',
            rfPlanning: 'RF planning',
            lldp: 'LLDP',
        };
        add(app, 'p', 'Limited or missing data · ' + d.gaps.map((g) => names[g] ?? g).join(', '), 'warn');
    }
    const metrics = add(app, 'div', undefined, 'metrics');
    for (const [name, glyph, value] of [
        ['Devices online', 'devices', d.summary.connectedDevices],
        ['Clients', 'clients', d.summary.clients],
        ['Wi-Fi clients', 'wifi', d.summary.wirelessClients],
        ['Findings', 'alert', d.findings.length],
    ]) {
        const cell = add(metrics, 'div'),
            label = add(cell, 'div', undefined, 'label');
        icon(label, glyph);
        add(label, 'span', name);
        const stat = add(cell, 'b', show(value));
        if (glyph === 'devices') add(stat, 'small', ' / ' + show(d.summary.managedDevices));
    }
    const nav = add(app, 'nav'),
        panel = add(app, 'section');
    nav.setAttribute('aria-label', 'Network views');
    function card(name, style) {
        const box = add(panel, 'article', undefined, style);
        if (name) add(box, 'h2', name);
        return box;
    }
    function table(box, headers, rows) {
        if (!rows.length) {
            add(box, 'p', 'No readings available. Check site access and controller support.');
            return;
        }
        const t = add(add(box, 'div', undefined, 'scroll'), 'table'),
            head = add(add(t, 'thead'), 'tr');
        headers.forEach((h) => add(head, 'th', h));
        const body = add(t, 'tbody');
        for (const values of rows) {
            const line = add(body, 'tr');
            for (const v of values) {
                const cell = add(line, 'td', show(v));
                if (typeof v === 'string' && /^\d+(\.\d+)?%$/.test(v) && parseFloat(v) <= 100) {
                    const bar = add(cell, 'meter');
                    bar.max = 100;
                    bar.value = parseFloat(v);
                    bar.setAttribute('aria-label', v);
                }
            }
        }
    }
    function chart(name, samples, key, unit) {
        const points = samples.filter((s) => Number.isFinite(s[key]) && s[key] >= 0 && Number.isFinite(s.time)).sort((a, b) => a.time - b.time);
        if (!points.length) return false;
        const box = card(name),
            peak = Math.max(...points.map((p) => p[key])),
            max = Math.max(peak, 1);
        const reading = add(box, 'div', undefined, 'reading');
        const value = add(reading, 'b', number.format(points.at(-1)[key]));
        add(value, 'small', unit + ' latest');
        add(reading, 'small', 'Peak ' + metric(peak, unit));
        const plot = add(box, 'div', undefined, 'plot');
        const graph = svg(plot, 'svg', { viewBox: '0 0 600 106', preserveAspectRatio: 'none', 'aria-hidden': true });
        const id = 'fill' + ++sequence,
            gradient = svg(svg(graph, 'defs', {}), 'linearGradient', { id, x1: 0, x2: 0, y1: 0, y2: 1 });
        for (const [offset, opacity] of [
            [0, 0.24],
            [1, 0.01],
        ])
            svg(gradient, 'stop', { offset, 'stop-color': 'currentColor', 'stop-opacity': opacity });
        const coords = points.map((p) => [
            points.length === 1 ? 300 : 6 + ((p.time - points[0].time) / (points.at(-1).time - points[0].time || 1)) * 588,
            103 - (98 * p[key]) / max,
        ]);
        const line = 'M' + coords.map((c) => c.join(' ')).join(' L');
        if (points.length > 1) svg(graph, 'path', { d: line + ' L594 106 H6 Z', fill: 'url(#' + id + ')' });
        svg(graph, 'path', {
            d: line,
            fill: 'none',
            stroke: 'currentColor',
            'stroke-width': 2,
            'stroke-linejoin': 'round',
            'vector-effect': 'non-scaling-stroke',
        });
        const tip = add(plot, 'output');
        const marker = svg(graph, 'circle', { r: 5, cx: coords.at(-1)[0], cy: coords.at(-1)[1], fill: 'currentColor' });
        coords.forEach(([x, y], index) => {
            const prev = coords[index - 1],
                next = coords[index + 1],
                left = prev ? (prev[0] + x) / 2 : 0,
                right = next ? (x + next[0]) / 2 : 600;
            const target = svg(graph, 'rect', { x: left, y: 0, width: right - left, height: 106, fill: 'transparent' });
            target.onpointerenter = () => {
                const point = points[index];
                tip.textContent = clock(point.time) + ' · ' + metric(point[key], unit);
                tip.style.display = 'block';
                tip.style.left = 'clamp(75px,' + x / 6 + '%,100% - 75px)';
                marker.setAttribute('cx', x);
                marker.setAttribute('cy', y);
            };
        });
        plot.onpointerleave = () => {
            tip.style.display = 'none';
            marker.setAttribute('cx', coords.at(-1)[0]);
            marker.setAttribute('cy', coords.at(-1)[1]);
        };
        const range = add(box, 'div', undefined, 'label ticks');
        add(range, 'span', clock(points[0].time));
        add(range, 'span', clock(points.at(-1).time));
        const info = add(box, 'details', undefined, 'samples');
        add(info, 'summary', 'View samples');
        table(
            info,
            ['Time', unit],
            points.map((p) => [time(p.time), number.format(p[key])])
        );
        return true;
    }
    const views = {
        Overview() {
            const box = card(null, 'findings wide');
            if (!d.findings.length) add(box, 'p', 'No findings in this snapshot. Review the collection limits below.');
            let group = box;
            for (const [index, f] of d.findings.entries()) {
                if (index === 2) {
                    group = add(box, 'details', undefined, 'remaining');
                    add(group, 'summary', 'Show remaining findings (' + number.format(d.findings.length - 2) + ')');
                }
                const section = add(group, 'details'),
                    label = add(section, 'summary');
                const warning = /warn|critical|high/i.test(f.severity);
                icon(add(label, 'span', undefined, warning ? 'alert' : 'alert info'), warning ? 'alert' : 'info');
                const copy = add(label, 'span', undefined, 'copy');
                add(copy, 'span', f.message);
                add(copy, 'small', [f.severity, f.basis?.replaceAll('_', ' ')].filter(Boolean).join(' · '));
                for (const [key, value] of Object.entries(f.details ?? {})) {
                    const label = key.replace(/([A-Z])/g, ' $1').toLowerCase();
                    add(section, 'p', label.charAt(0).toUpperCase() + label.slice(1) + ' · ' + (key.endsWith('At') ? time(value) : value));
                }
                f.evidence.forEach((line) => add(section, 'p', line));
                if (f.nextTool) add(add(section, 'p', 'Inspect with '), 'code', f.nextTool);
            }
            const s = d.latency.find((port) => port.samples.some((sample) => Number.isFinite(sample.latency)));
            if (!s || !chart('Internet latency · Port ' + show(s.portId), s.samples, 'latency', ' ms'))
                add(card('Internet latency'), 'p', 'No timed samples. Open WAN for current link readings.');
            const radio = card('Busiest Wi-Fi channels');
            const channels = d.channels
                .filter((c) => Number.isFinite(c.channelUtilization) && c.channelUtilization >= 0 && c.channelUtilization <= 100)
                .sort((a, b) => b.channelUtilization - a.channelUtilization);
            if (!channels.length) add(radio, 'p', 'No utilization readings. Check the Wi-Fi view for interference data.');
            for (const c of channels.slice(0, 4)) {
                const line = add(radio, 'div', undefined, 'channel');
                add(line, 'strong', 'Channel ' + show(c.channel));
                add(line, 'span', bandName(c.band));
                add(line, 'small', metric(c.channelUtilization, '%'));
                const bar = add(add(radio, 'div', undefined, 'track'), 'span');
                bar.style.width = c.channelUtilization + '%';
            }
            const info = add(panel, 'details', undefined, 'limits wide');
            add(info, 'summary', 'Collection limits');
            d.limitations.forEach((line) => add(info, 'p', line));
        },
        Topology() {
            const box = card('Device connections');
            add(box, 'p', 'Select a device to see its upstream link. The controller may show cached paths.');
            if (!d.devices.length) add(box, 'p', 'No devices in this snapshot. Check site access.');
            for (const n of d.devices) {
                const line = add(box, 'details', undefined, 'path');
                line.style.marginInlineStart = Math.min(36, n.depth * 5 || 0) + '%';
                const label = add(line, 'summary');
                icon(label, n.type === 'ap' ? 'wifi' : n.type);
                const name = add(label, 'span', undefined, 'device');
                add(name, 'bdi', show(n.name ?? n.mac));
                add(
                    name,
                    'small',
                    n.status === 1 ? 'Connected' : n.status === 0 ? 'Disconnected' : 'Status unknown',
                    n.status === 1 ? 'ok' : n.status === 0 ? 'warn' : ''
                );
                add(line, 'p', show(n.model) + ' · ' + show(n.mac));
                add(
                    line,
                    'p',
                    n.unplaced ? 'Path unknown' : n.parent ? 'Upstream ' + n.parent + ' · ' + metric(n.linkSpeed, ' Mbps') : 'Controller root'
                );
            }
        },
        WAN() {
            table(
                card('WAN links'),
                ['Gateway', 'Port', 'Latency', 'Packet loss'],
                d.links.map((l) => [l.gatewayMac, l.name ?? l.port, metric(l.latency, ' ms'), metric(l.loss, '%')])
            );
            for (const s of d.latency) chart('Site ISP latency · Port ' + show(s.portId), s.samples, 'latency', ' ms');
        },
        Traffic() {
            add(panel, 'p', 'Controller observations in MB. Reset and accumulation behavior may vary.');
            for (const group of d.traffic)
                for (const key of ['txData', 'rxData', 'dxData'])
                    chart(
                        (group.key.startsWith('ap') ? 'Access points' : 'Switches') +
                            ' · ' +
                            { txData: 'Sent', rxData: 'Received', dxData: 'Received (dxData)' }[key],
                        group.samples,
                        key,
                        ' MB'
                    );
            if (!panel.querySelector('article')) add(panel, 'p', 'No timed traffic data. Check the controller’s reporting window.');
        },
        'Wi-Fi'() {
            table(
                card('Channel utilization'),
                ['Band', 'Channel', 'Clients', 'Utilization'],
                d.channels.map((c) => [bandName(c.band), c.channel, c.clientNum, metric(c.channelUtilization, '%')])
            );
            table(
                card('AP interference'),
                ['Access point', 'Band', 'Interference'],
                d.interference.map((a) => [a.name ?? a.mac, bandName(a.band), metric(a.interUtil, '%')])
            );
        },
        Ports() {
            table(
                card('Switch ports'),
                ['Switch', 'Port', 'Name', 'Link', 'PoE'],
                d.ports.map((p) => [
                    p.switchName ?? p.switchMac,
                    p.port,
                    p.portName,
                    p.linkUp === true ? 'Up' : p.linkUp === false ? 'Down' : p.linkStatus,
                    metric(p.poePower, ' W'),
                ])
            );
        },
        Clients() {
            table(
                card('Client connections'),
                ['Client', 'Network', 'AP', 'Signal', 'SNR'],
                d.clients.map((c) => [
                    c.name ?? c.mac,
                    c.wireless === false ? 'Wired' : c.ssid,
                    c.apName,
                    metric(c.rssi, ' dBm'),
                    metric(c.snr, ' dB'),
                ])
            );
        },
    };
    for (const [name, view] of Object.entries(views)) {
        const btn = add(nav, 'button', name);
        btn.onclick = () => {
            for (const b of nav.children) b.setAttribute('aria-pressed', String(b === btn));
            panel.replaceChildren();
            panel.className = name === 'Overview' ? 'overview' : '';
            panel.setAttribute('aria-label', name);
            view();
        };
    }
    nav.firstChild.click();
}
const sample = document.getElementById('sample');
if (sample) render(JSON.parse(sample.textContent), true);
else if (parent !== window) {
    const send = (msg) => parent.postMessage({ jsonrpc: '2.0', ...msg }, '*');
    const theme = (ctx) => {
        if (['light', 'dark'].includes(ctx?.theme)) document.documentElement.style.colorScheme = ctx.theme;
    };
    let active = false;
    let observer;
    window.addEventListener('message', (e) => {
        if (e.source !== parent || e.data?.jsonrpc !== '2.0') return;
        const { id, method, result, params } = e.data;
        if (!active && id === 1 && result) {
            active = true;
            theme(result.hostContext);
            send({ method: 'ui/notifications/initialized', params: {} });
            observer = new ResizeObserver(() =>
                send({ method: 'ui/notifications/size-changed', params: { height: Math.ceil(app.getBoundingClientRect().height) } })
            );
            observer.observe(app);
        } else if (method === 'ui/notifications/host-context-changed') theme(params);
        else if (method === 'ui/notifications/tool-result') {
            try {
                const report = params.structuredContent ?? JSON.parse(params.content[0].text);
                if (report.truncated && report.reason) app.textContent = report.reason;
                else render(report);
            } catch {
                app.textContent = 'Dashboard unavailable. Check the tool result.';
            }
        } else if (method === 'ui/resource-teardown') {
            observer?.disconnect();
            app.replaceChildren();
            send({ id, result: {} });
        }
    });
    send({
        id: 1,
        method: 'ui/initialize',
        params: { appInfo: { name: 'Omada MCP', version: '1.0.0' }, appCapabilities: {}, protocolVersion: '2026-01-26' },
    });
}
