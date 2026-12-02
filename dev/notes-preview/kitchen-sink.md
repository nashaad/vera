## Kitchen sink · The pirate crow’s log

[[#Watch log|Jump to the watch log]]

### Sailing orders

Sail Monday with toast. Change the day in one tab and the provisions in another.

The lookout found a brass button in the rigging. Drag this entry above the sailing orders.

### Notes in the chart margin

**Port watch**, *light fog*, ~~lost spoon~~, `crow-0000`, ==shoal ahead==. The navigator marked H~2~O on the water barrel and 3^2^ on the crate of nine buttons. Compare [[#Navigator’s sketch|Reef chart]] with the [Cornell crow guide](https://www.allaboutbirds.org/guide/American_Crow/overview).

### The hoard

- Galley shelf
  - Two crusts of toast
  - One silver teaspoon
- Chart chest
  - Three brass buttons

1. Sound the channel
2. Record the bearing
3. Signal the flock

- [x] Count the spoons
- [ ] Ask the lookout where the compass went

> The compass was in the nest.
>
> So was the spare compass.

### Watch log

| Watch | Lookout | Bearing | Report |
| --- | --- | ---: | --- |
| Dawn | Crow 01 | 045° | Reef off the port bow |
| Noon | Crow 02 | 090° | Silver glint on the buoy |
| Dusk | Crow 03 | 120° | Three crows home |
| Night | Crow 04 | 180° | |

### Two pages of the chart

> [!col]
>> [!col-md]
>> **Lookout’s report**
>>
>> A red buoy marks the reef. See [[#Navigator’s sketch|Reef chart]].
>
>> [!col-md]
>> **Quartermaster’s tally**
>>
>> Four crows, three buttons, one missing crust.

### Tally the loot

```python
from collections import Counter

hoard = ["button", "spoon", "button", "button"]
print(Counter(hoard).most_common(1))
```

### Pilot’s notes

> [!warning]
> At low tide, leave the red buoy to port.

Crow’s nest
: The lookout’s perch. Also where the spoons keep turning up.

The dusk watch counted three returning crows.[^watch]

[^watch]: The fourth was already asleep in the chart chest.

---

### Navigator’s sketch

![The pirate crow’s route past the reef](reef-chart.png)

## Callout gallery

> [!note]
> The lookout marked the reef on the chart.

> [!abstract]
> Three sightings, two buoys, one missing compass.

> [!info]
> The tide turns at the second bell.

> [!todo]
> Return the spoon to the galley.

> [!tip]
> Sight along the mast to check the bearing.

> [!success]
> All four crows returned to the roost.

> [!question]
> Who moved the red buoy?

> [!warning]
> Leave the red buoy to port.

> [!failure]
> The first sounding missed the channel.

> [!danger]
> Breakers cover the reef at high tide.

> [!bug]
> The tally counted the same button twice.

> [!example]
> A brass button counts as one piece of loot.

> [!quote]
> The compass was in the nest.

### Foldable callouts

> [!tip]+ Reading the reef chart
> Sight along the mast to check the bearing.

> [!info]- Quartermaster’s count
> Four crows, three buttons, one missing crust.

## Obsidian syntax samples

- Internal note link: [[Reef chart]]
- Same-note heading: [[#Watch log|Jump to the watch log]]
- File embed: ![[reef-chart.png]]
- Block embed: ![[#^lookout-bearing]]

The lookout recorded a bearing of 045°. ^lookout-bearing

The watch ended at dusk.[^gallery-watch]

[^gallery-watch]: The lookout rang the bell twice.

%%The quartermaster will recount the buttons tomorrow.%%

~~Lost compass~~ and ==recovered compass==.

```text
bearing = 045°
```

- [ ] Inspect the buoy
- [x] Count the returning crows

| Lookout | Bearing |
| --- | ---: |
| Crow 01 | 045° |

### Formatted table cells

| Log entry | Chart detail | Bearing |
| :--- | :---: | ---: |
| [[#Watch log\|Lookout’s watch]] | **Port** in *light fog* | 045° |
| Reef sketch | ![[reef-chart.png\|200]] | 090° |
