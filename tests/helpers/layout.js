// Shared by the layout tests and the publish gate so both judge the buttons identically.
export async function measureColumns(page) {
  return page.evaluate(() => {
    const columns = [...document.querySelectorAll(".fixed-service-grid > .fixed-service-column")];
    const rect = element => {
      const box = element.getBoundingClientRect();
      return { top: box.top, bottom: box.bottom };
    };
    return {
      columns: columns.map(column => [...column.children].map(rect)),
      clipped: [...document.querySelectorAll(".fixed-service-grid button, .fixed-service-grid .fixed-service-label")]
        .filter(element => element.scrollWidth > element.clientWidth + 1 || element.scrollHeight > element.clientHeight + 1)
        .map(element => element.textContent.trim().replace(/\s+/g, " ")),
      pageOverflow: document.documentElement.scrollWidth > window.innerWidth
    };
  });
}

export function layoutFailures({ columns, clipped, pageOverflow }, label) {
  if (columns.length !== 2 || columns[0].length !== columns[1].length) return [`${label}: the two player columns are not comparable`];
  const failures = [];
  columns[0].forEach((left, row) => {
    const right = columns[1][row];
    if (Math.abs(left.top - right.top) > 0.5 || Math.abs(left.bottom - right.bottom) > 0.5) {
      failures.push(`${label}: row ${row} is offset by ${(right.top - left.top).toFixed(1)}px top / ${(right.bottom - left.bottom).toFixed(1)}px bottom`);
    }
  });
  if (clipped.length) failures.push(`${label}: clipped text: ${clipped.join(", ")}`);
  if (pageOverflow) failures.push(`${label}: page scrolls sideways`);
  return failures;
}

// Swiping right walks back from the next point into the last logged point's Service step.
export async function swipeBack(page, times = 1) {
  for (let swipe = 0; swipe < times; swipe += 1) {
    await page.evaluate(() => {
      const target = document.querySelector(".swipe-surface");
      const touch = x => new Touch({ identifier: 1, target, clientX: x, clientY: 400 });
      const fire = (type, x) => target.dispatchEvent(new TouchEvent(type, {
        bubbles: true, cancelable: true, changedTouches: [touch(x)], touches: type === "touchend" ? [] : [touch(x)]
      }));
      fire("touchstart", 80);
      fire("touchend", 260);
    });
    await page.waitForTimeout(250);
  }
}
