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
