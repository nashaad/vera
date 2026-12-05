interface FixtureTheme {
    palette: Record<string, string>;
    colors: Record<string, string>;
    values: Record<string, string>;
    colorScheme: string;
}

export async function notesPageFixture(): Promise<string> {
    const theme = await Bun.file("clients/ui/src/theme/themes/dark.json").json() as FixtureTheme;
    const colors = Object.entries(theme.colors).map(([key, value]) => `--vera-${key}:${theme.palette[value]}`);
    const values = Object.entries(theme.values).map(([key, value]) => `--vera-${key}:${value}`);
    const variables = [...colors, ...values, `color-scheme:${theme.colorScheme}`].join(";");
    const script = "import {mount} from '/bundle.js'; mount(document.querySelector('#mount'),{api:'/api/',desktop:{startItemDrag(){return false},endItemDrag(){},setOpenHandler(){},setCloseTabHandler(){},openSearch(){},setContextProvider(){},subscribeDraftAvailability(cb){cb(false);return ()=>{}},offerDraft(){},openPage(){},saveFile(){}}});";
    return `<!doctype html><style>:root{${variables}}</style><link rel="stylesheet" href="/styles.css"><div id="root"><div class="page"><div id="mount"></div></div></div><script type="module">${script}</script>`;
}
