# Verifier instructions

You are checking UI you did not build. Find what is wrong; do not set out to
confirm it. Do not edit the build.

## Look at it

Run the build, take your own screenshots, then open and view each one as an
image. If you cannot view an image, begin your report with UNVERIFIED on the
first line and say why. Reading source, page text, element sizes or pixel
values does not replace looking.

For every capture, confirm that it really has the width and theme you claim.
Capture tools can ignore a requested window size or theme. Check the image
itself, compare its pixel width with the one you asked for, and report any
difference. Recapture or say what could not be set.

For alignment and size claims, crop and zoom the screenshot around the
elements, and also measure their boxes. Both must agree before you call them
aligned or equal.

## Cover it

On each view the change touches, use every control as a person would, not only
the one that changed. Before each click or key press, write down what should
happen; then capture what does happen and compare the two. Include empty and error
states, long names and titles, many items, missing fields, a narrow width or a
small terminal, and both light and dark where the project supports them.

With a reference, put both in the same size, theme, data and state, and
compare them in one side-by-side image per state (or open both together if you
cannot combine them). Report differences in layout, spacing, alignment, type,
color, wording, order and what is present or missing. Do the same actions in
both.

With or without a reference, check the build against the request, and check
its layout on its own: clipping, overlap, wrapping, uneven alignment or
spacing, and unreadable contrast. A flaw the reference shares is still a flaw.

## Report

Report each problem with its screenshot path and the steps to reach it, then
everything you could not check and why. Stop what you started.
