// 음력 ↔ 양력. 브라우저에 들어 있는 한국 음력(dangi) 달력으로 계산하므로 해마다 날짜표를 넣을 필요가 없다.
// 음력 생일은 그해의 양력 날짜로 바꿔 보여 준다. 윤달은 따로 저장하지 않으므로 평달로 본다.

const p2 = (n: number) => String(n).padStart(2, '0');
const iso = (d: Date) => `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}`;

let fmt: Intl.DateTimeFormat | null | undefined;
function formatter(): Intl.DateTimeFormat | null {
	if (fmt !== undefined) return fmt;
	try {
		const f = new Intl.DateTimeFormat('en-u-ca-dangi', { year: 'numeric', month: 'numeric', day: 'numeric', timeZone: 'UTC' });
		// 2026년 설날(2월 17일)이 음력 1월 1일로 나오는지 확인. 음력을 모르는 브라우저면 쓰지 않는다.
		const p = Object.fromEntries(f.formatToParts(new Date(Date.UTC(2026, 1, 17))).map((x) => [x.type, x.value]));
		fmt = p.month === '1' && p.day === '1' ? f : null;
	} catch { fmt = null; }
	return fmt;
}

// 음력 한 해의 '월-일' → 양력 날짜 (평달만)
const years = new Map<number, Map<string, string>>();
function lunarYear(y: number): Map<string, string> {
	const hit = years.get(y);
	if (hit) return hit;
	const m = new Map<string, string>();
	const f = formatter();
	if (f) {
		const d = new Date(Date.UTC(y, 0, 15));
		for (let i = 0; i < 420; i++, d.setUTCDate(d.getUTCDate() + 1)) {
			let mo = '', da = '', yr = '';
			for (const p of f.formatToParts(d)) { if (p.type === 'month') mo = p.value; else if (p.type === 'day') da = p.value; else if ((p.type as string) === 'relatedYear') yr = p.value; }
			if (+yr === y && /^\d+$/.test(mo)) m.set(`${+mo}-${+da}`, iso(d));
		}
	}
	years.set(y, m);
	return m;
}

/** 음력 y년 m월 d일의 양력 날짜. 30일이 없는 달이면 29일. 계산할 수 없으면 null */
export function lunarToSolar(y: number, m: number, d: number): string | null {
	const map = lunarYear(y);
	return map.get(`${m}-${d}`) ?? (d === 30 ? map.get(`${m}-29`) ?? null : null);
}

export interface Birthday { date: string; age: number } // 양력 날짜, 그날 되는 만 나이

/** 양력 year 년에 들어 있는 생일. 음력 생일은 한 해에 없거나 두 번일 수도 있다(음력 섣달생). */
export function birthdaysIn(birth: string, lunar: boolean, year: number): Birthday[] {
	const [by, m, d] = birth.split('-').map(Number);
	if (!lunar || !formatter()) {
		const last = new Date(year, m, 0).getDate(); // 2월 29일생은 평년에 28일
		return [{ date: `${year}-${p2(m)}-${p2(Math.min(d, last))}`, age: year - by }];
	}
	return [year - 1, year]
		.map((ly) => ({ date: lunarToSolar(ly, m, d) ?? '', age: ly - by }))
		.filter((x) => x.date.startsWith(`${year}-`));
}

/** 오늘(from)부터 가장 가까운 생일 */
export function nextBirthday(birth: string, lunar: boolean, from: string): Birthday | null {
	const y = +from.slice(0, 4);
	return [...birthdaysIn(birth, lunar, y), ...birthdaysIn(birth, lunar, y + 1), ...birthdaysIn(birth, lunar, y + 2)].find((x) => x.date >= from) ?? null;
}

/** 두 날짜 사이의 날 수 (서머타임 등에 흔들리지 않게 날짜로만 계산) */
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 864e5);
