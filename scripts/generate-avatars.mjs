import { writeFileSync, mkdirSync } from 'node:fs';
mkdirSync('public/avatars', { recursive: true });
const colors = [
 ['#c5d9cc','#435f50','#253d35','#e2bba1'],['#f0dab4','#bd724c','#5b3b29','#f1c9ab'],
 ['#c5d6e0','#4e7181','#323a4b','#d5a688'],['#d9d7bb','#7e8b4c','#3f4431','#eac5aa'],
 ['#edd0bd','#b46c4e','#744536','#f5d1b5'],['#d4cbe0','#7a6996','#3e354a','#ddbaaa'],
 ['#cdd8bc','#718250','#483d2c','#edc6a4'],['#d3e1df','#688b86','#353f42','#e3b9a0']
];
colors.forEach(([bg,shirt,hair,skin],i) => {
 const longHair = i % 2 === 1;
 const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512"><defs><radialGradient id="b"><stop stop-color="#ffffff" stop-opacity=".35"/><stop offset="1" stop-color="${bg}"/></radialGradient></defs><rect width="512" height="512" fill="${bg}"/><rect width="512" height="512" fill="url(#b)"/><circle cx="${380-i*13}" cy="115" r="64" fill="#fff" opacity=".22"/><path d="M0 370Q130 275 260 370T512 350V512H0" fill="${shirt}" opacity=".16"/>${longHair?`<path d="M140 292Q115 94 256 94Q400 94 373 330L343 393H162Z" fill="${hair}"/>`:''}<path d="M97 512Q104 357 221 353H291Q411 357 419 512" fill="${shirt}"/><path d="M225 321V365Q255 396 287 365V321" fill="${skin}"/><ellipse cx="256" cy="241" rx="102" ry="123" fill="${skin}"/><path d="M155 237Q126 103 244 100Q363 84 365 232L339 208L325 159Q269 201 181 178L168 240Z" fill="${hair}"/><ellipse cx="211" cy="246" rx="8" ry="10" fill="${hair}"/><ellipse cx="300" cy="246" rx="8" ry="10" fill="${hair}"/><path d="M249 252L242 280H256" fill="none" stroke="#b67c66" stroke-width="5" stroke-linecap="round"/><path d="M227 302Q255 326 284 300" fill="none" stroke="#994e40" stroke-width="7" stroke-linecap="round"/><ellipse cx="195" cy="279" rx="17" ry="9" fill="#d89078" opacity=".3"/><ellipse cx="317" cy="279" rx="17" ry="9" fill="#d89078" opacity=".3"/>${i%3===0?'<g fill="none" stroke="#6b6255" stroke-width="6"><rect x="177" y="226" width="69" height="46" rx="18"/><rect x="266" y="226" width="69" height="46" rx="18"/><path d="M246 243H266"/></g>':''}<path d="M190 369L222 352L255 391L290 352L324 369L289 422L255 392L219 422Z" fill="#fff" opacity=".34"/><path d="M259 407V512" stroke="#fff" stroke-opacity=".2" stroke-width="3"/></svg>`;
 writeFileSync(`public/avatars/avatar-${String(i+1).padStart(2,'0')}.svg`,svg);
});
