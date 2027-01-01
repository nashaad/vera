import { CheckIcon, ColumnsIcon, ListIcon, SlidersIcon } from "../../components/Icons.tsx";
import { catalogSorts, type CatalogSort } from "./catalog-page-data.ts";
import { ArcToolbarMenu } from "./TaskFilters.tsx";
import type { CatalogColumn } from "./CatalogTable.tsx";

const sortLabels: Record<CatalogSort, string> = {
    name: "Name", newest: "Newest first", oldest: "Oldest first", target_date: "Target date",
};

export function catalogOrderFrom(value: unknown): CatalogSort {
    return catalogSorts.find((sort) => sort === value) ?? "name";
}

export interface CatalogDisplayMenuProps {
    order: CatalogSort;
    onOrder: (order: CatalogSort) => void;
    layout?: { value: "list" | "board"; onChange: (layout: "list" | "board") => void };
    properties?: { choices: readonly CatalogColumn[]; value: readonly CatalogColumn[]; onChange: (value: readonly CatalogColumn[]) => void };
    archived?: { value: boolean; onChange: (value: boolean) => void };
}

export function CatalogDisplayMenu({ order, onOrder, layout, properties, archived }: CatalogDisplayMenuProps) {
    return <ArcToolbarMenu trigger={<><SlidersIcon />Display</>}>
        <h3>Display</h3>
        {layout && <div className="arc-pills" role="group" aria-label="Layout">{(["list", "board"] as const).map((mode) =>
            <button key={mode} type="button" className="filter-pill" aria-pressed={layout.value === mode}
                onClick={() => layout.onChange(mode)}>{mode === "list" ? <><ListIcon />List</> : <><ColumnsIcon />Board</>}</button>)}</div>}
        <label>Order by<select value={order} onChange={(event) => onOrder(event.target.value as CatalogSort)}>
            {catalogSorts.map((sort) => <option key={sort} value={sort}>{sortLabels[sort]}</option>)}
        </select></label>
        {archived && <label className="arc-display-check"><input type="checkbox" checked={archived.value} onChange={(event) => archived.onChange(event.target.checked)} /> Show archived</label>}
        {properties && <>
            <h3>Properties</h3>
            <div className="arc-pills" role="group" aria-label="Properties">{properties.choices.map((column) =>
                <button key={column} type="button" className="filter-pill" aria-pressed={properties.value.includes(column)}
                    onClick={() => properties.onChange(properties.choices.filter((key) => key === column ? !properties.value.includes(key) : properties.value.includes(key)))}>
                    {properties.value.includes(column) && <CheckIcon />}{column}</button>)}</div>
        </>}
    </ArcToolbarMenu>;
}
