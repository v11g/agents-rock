// E2E fixture: a batch script whose slow function dominates.
function slowFn() {
  let x = 0;
  for (let i = 0; i < 2e7; i++) x += Math.sqrt(i);
  return x;
}

function main() {
  let total = 0;
  for (let n = 0; n < 5; n++) total += slowFn();
  console.log(total > 0 ? 'done' : 'odd');
}

main();
