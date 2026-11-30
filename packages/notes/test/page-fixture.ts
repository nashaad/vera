interface FixtureTheme {
    palette: Record<string, string>;
    colors: Record<string, string>;
    values: Record<string, string>;
    colorScheme: string;
}

export async function notesPageFixture(source = false): Promise<string> {
    const theme = await Bun.file("clients/ui/src/theme/themes/dark.json").json() as FixtureTheme;
    const colors = Object.entries(theme.colors).map(([key, value]) => `--vera-${key}:${theme.palette[value]}`);
    const values = Object.entries(theme.values).map(([key, value]) => `--vera-${key}:${value}`);
    const variables = [...colors, ...values, `color-scheme:${theme.colorScheme}`].join(";");
    const script = source
        ? "import {mount} from '/source-bundle.js'; mount(document.querySelector('#mount'),{api:'/api/'});"
        : "import {mount} from '/bundle.js'; mount(document.querySelector('#mount'),{api:'/api/',desktop:{setContextProvider(){},subscribeDraftAvailability(cb){cb(false);return ()=>{}},offerDraft(){},openPage(){},saveFile(){}}});";
    return `<!doctype html><style>:root{${variables}}</style><link rel="stylesheet" href="/styles.css"><div id="root"><div class="page"><div id="mount"></div></div></div><script type="module">${script}</script>`;
}
