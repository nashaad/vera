import chart from "./reef-chart.png";

export function imageURL(ref: string) {
    return ref === "reef-chart.png" ? chart : ref;
}
