function clearChartData(view = mainView) {
    for (const ds of view.datasets) {
        ds.data = [];
    }
    view.xAutoRange = true;
    view.isPanning = false;
    view.chart.options.scales.x.min = undefined;
    view.chart.options.scales.x.max = undefined;
    view.chart.update("none");
}

function appendChartPoint(view, ch, x, y) {
    const data = view.datasets[ch].data;
    data.push({ x, y });
    if (data.length > 5000) {
        data.shift();
    }
    if (view.xAutoRange) {
        view.chart.options.scales.x.min = undefined;
        view.chart.options.scales.x.max = undefined;
    }
    view.chart.update("none");
}

function drawCurrentSession() {
    clearChartData();
    if (!state.currentSession) {
        return;
    }
    const baselineCurrents = Array(10).fill(null);
    let baselineReady = false;
    for (const row of state.currentSession.records) {
        if (row.ch < 0 || row.ch > 9) continue;
        if (baselineCurrents[row.ch] === null) {
            baselineCurrents[row.ch] = row.current;
        }
        if (!baselineReady) {
            baselineReady = baselineCurrents.every((v) => v !== null);
        }
        if (!baselineReady) {
            continue;
        }
        mainView.datasets[row.ch].data.push({ x: row.t, y: row.current - baselineCurrents[row.ch] });
    }
    mainView.chart.update("none");
}

function getDataBoundsX(view) {
    let minX = null;
    let maxX = null;
    for (const ds of view.datasets) {
        for (const p of ds.data) {
            if (typeof p.x !== "number") continue;
            minX = minX === null ? p.x : Math.min(minX, p.x);
            maxX = maxX === null ? p.x : Math.max(maxX, p.x);
        }
    }
    return { minX, maxX };
}

function getPixelXFromEvent(view, event) {
    const rect = view.chart.canvas.getBoundingClientRect();
    return event.clientX - rect.left;
}

function onWheelZoom(view, event) {
    event.preventDefault();
    const xScale = view.chart.scales.x;
    if (!xScale) return;

    const pixelX = getPixelXFromEvent(view, event);
    const centerX = xScale.getValueForPixel(pixelX);
    if (typeof centerX !== "number" || Number.isNaN(centerX)) return;

    const { minX: dataMin, maxX: dataMax } = getDataBoundsX(view);
    if (dataMin === null || dataMax === null) return;

    const currentMin = typeof xScale.min === "number" ? xScale.min : dataMin;
    const currentMax = typeof xScale.max === "number" ? xScale.max : dataMax;
    if (currentMax - currentMin <= 0) return;

    const factor = event.deltaY < 0 ? 0.85 : 1.15;
    let nextMin = centerX - (centerX - currentMin) * factor;
    let nextMax = centerX + (currentMax - centerX) * factor;

    const minRange = 0.2;
    if (nextMax - nextMin < minRange) {
        const half = minRange / 2;
        nextMin = centerX - half;
        nextMax = centerX + half;
    }

    if (nextMin < dataMin) {
        const shift = dataMin - nextMin;
        nextMin += shift;
        nextMax += shift;
    }
    if (nextMax > dataMax) {
        const shift = nextMax - dataMax;
        nextMin -= shift;
        nextMax -= shift;
    }

    nextMin = Math.max(nextMin, dataMin);
    nextMax = Math.min(nextMax, dataMax);

    const fullRange = Math.abs(nextMin - dataMin) <= 1e-6 && Math.abs(nextMax - dataMax) <= 1e-6;
    if (event.deltaY >= 0 && fullRange) {
        view.xAutoRange = true;
        view.chart.options.scales.x.min = undefined;
        view.chart.options.scales.x.max = undefined;
    } else {
        view.xAutoRange = false;
        view.chart.options.scales.x.min = nextMin;
        view.chart.options.scales.x.max = nextMax;
    }
    view.chart.update("none");
}

function onPanStart(view, event) {
    if (event.button !== 0) return;
    view.isPanning = true;
    view.lastPanX = getPixelXFromEvent(view, event);
    view.chart.canvas.style.cursor = "grabbing";
    event.preventDefault();
}

function onPanMove(view, event) {
    if (!view.isPanning) return;
    const xScale = view.chart.scales.x;
    if (!xScale) return;

    const { minX: dataMin, maxX: dataMax } = getDataBoundsX(view);
    if (dataMin === null || dataMax === null) return;

    const currentPixelX = getPixelXFromEvent(view, event);
    const currentMin = typeof xScale.min === "number" ? xScale.min : dataMin;
    const currentMax = typeof xScale.max === "number" ? xScale.max : dataMax;

    if (currentMax - currentMin <= 0 || currentMax - currentMin >= dataMax - dataMin) {
        view.lastPanX = currentPixelX;
        return;
    }

    const prevValue = xScale.getValueForPixel(view.lastPanX);
    const currValue = xScale.getValueForPixel(currentPixelX);
    if (typeof prevValue !== "number" || typeof currValue !== "number") {
        view.lastPanX = currentPixelX;
        return;
    }

    const delta = currValue - prevValue;
    let nextMin = currentMin - delta;
    let nextMax = currentMax - delta;

    if (nextMin < dataMin) {
        const shift = dataMin - nextMin;
        nextMin += shift;
        nextMax += shift;
    }
    if (nextMax > dataMax) {
        const shift = nextMax - dataMax;
        nextMin -= shift;
        nextMax -= shift;
    }

    view.xAutoRange = false;
    view.chart.options.scales.x.min = nextMin;
    view.chart.options.scales.x.max = nextMax;
    view.chart.update("none");
    view.lastPanX = currentPixelX;
    event.preventDefault();
}

function onPanEnd(view) {
    view.isPanning = false;
    view.chart.canvas.style.cursor = "default";
}

function bindChartView(view) {
    const canvas = view.chart.canvas;
    canvas.addEventListener("wheel", (event) => onWheelZoom(view, event), { passive: false });
    canvas.addEventListener("mousedown", (event) => onPanStart(view, event));
    canvas.addEventListener("mousemove", (event) => onPanMove(view, event));
    canvas.addEventListener("mouseleave", () => onPanEnd(view));
    canvas.addEventListener("mouseup", () => onPanEnd(view));
}
