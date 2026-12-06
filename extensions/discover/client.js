(() => {
    const channel = "vera-discover-v1";
    const root = document.getElementById("root");
    const posts = window.discoverFeed.posts;
    let models;
    let onlyMine = false;
    let selected;
    let postIndex = 0;
    let axis = "costPerTask";
    const send = (type, model) => parent.postMessage(model === undefined ? { channel, type } : { channel, type, model }, "*");
    function node(tag, text) {
        const result = document.createElement(tag);
        result.textContent = text;
        return result;
    }
    function draw() {
        root.replaceChildren(node("h1", "Discover models"));
        const personalize = node("button", "Personalize…");
        personalize.onclick = () => send("request-model-list");
        root.append(personalize);
        if (models !== undefined) {
            const label = document.createElement("label");
            const checkbox = document.createElement("input");
            checkbox.type = "checkbox";
            checkbox.checked = onlyMine;
            checkbox.onchange = () => { onlyMine = checkbox.checked; draw(); };
            label.append(checkbox, "Only mine");
            root.append(label);
        }
        const post = posts[postIndex];
        if (post === undefined) return;
        const article = document.createElement("article");
        article.append(node("p", post.date), node("h2", post.title));
        const pickRows = document.createElement("div");
        pickRows.className = "picks";
        for (const pick of post.picks) {
            const button = node("button", `${pick.role}\n${pick.model}\n${pick.blurb}`);
            button.onclick = () => { selected = pick.model; send("select", selected); draw(); };
            pickRows.append(button);
        }
        article.append(pickRows);
        const axes = document.createElement("div");
        axes.append(node("span", "Pareto frontier"));
        for (const [label, value] of [["Cost", "costPerTask"], ["Time", "timePerTask"]]) {
            const button = node("button", label);
            button.setAttribute("aria-pressed", String(axis === value));
            button.onclick = () => { axis = value; draw(); };
            axes.append(button);
        }
        article.append(axes);
        const points = post.points.filter((point) => !onlyMine || models?.some((model) => model.model === point.id));
        const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
        svg.setAttribute("viewBox", "0 0 400 240");
        svg.setAttribute("role", "group");
        svg.setAttribute("aria-label", "Model comparison by " + (axis === "costPerTask" ? "cost" : "time"));
        const xmax = Math.max(1, ...points.map((point) => point[axis]));
        const scores = points.map((point) => point.score);
        const min = Math.min(0, ...scores);
        const max = Math.max(min + 1, ...scores);
        const xy = (point) => [20 + point[axis] / xmax * 360, 220 - (point.score - min) / (max - min) * 200];
        let best = -Infinity;
        const frontier = points.slice().sort((a, b) => a[axis] - b[axis] || b.score - a.score).filter((point) => { if (point.score <= best) return false; best = point.score; return true; });
        const line = document.createElementNS(svg.namespaceURI, "polyline");
        line.setAttribute("points", frontier.map((point) => xy(point).join(",")).join(" "));
        line.setAttribute("class", "frontier");
        svg.append(line);
        for (const point of points) {
            const [x, y] = xy(point);
            const circle = document.createElementNS(svg.namespaceURI, "circle");
            circle.setAttribute("cx", String(x)); circle.setAttribute("cy", String(y)); circle.setAttribute("r", "6");
            circle.setAttribute("tabindex", "0"); circle.setAttribute("role", "button"); circle.setAttribute("aria-label", `${point.name}, score ${point.score}`);
            if (models !== undefined && !models.some((model) => model.model === point.id)) circle.setAttribute("class", "hollow");
            const select = () => { selected = point.id; send("select", point.id); draw(); };
            circle.addEventListener("click", select);
            circle.addEventListener("keydown", (event) => { if (event.key === "Enter" || event.key === " ") select(); });
            svg.append(circle);
        }
        article.append(svg, node("p", axis === "costPerTask" ? "Cost per task" : "Time per task"));
        const point = post.points.find((item) => item.id === selected);
        if (point !== undefined) {
            const detail = document.createElement("section");
            detail.className = "detail";
            detail.append(node("h3", point.name), node("p", point.maker), node("p", `Score ${point.score} · $${point.costPerTask} per task · ${point.timePerTask}s per task`), node("p", point.note));
            const add = node("button", "Add to chat");
            add.onclick = () => send("add-to-chat", point.id);
            detail.append(add);
            article.append(detail);
        }
        root.append(article);
        if (posts.length > 1) {
            const earlier = document.createElement("nav");
            earlier.append(node("h3", "Earlier posts"));
            posts.forEach((item, index) => { const button = node("button", `${item.title} · ${item.date}`); button.onclick = () => { postIndex = index; selected = undefined; draw(); }; earlier.append(button); });
            root.append(earlier);
        }
    }
    window.addEventListener("message", (event) => {
        if (event.source !== parent || !event.data || event.data.channel !== channel || event.data.type !== "model-list" || !Array.isArray(event.data.models)) return;
        models = event.data.models;
        draw();
    });
    draw();
})();
