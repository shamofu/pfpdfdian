import { describe, expect, it } from "vitest";
import { formatBibEntry, parseBibtex } from "../../src/core/bibtex";

describe("parseBibtex", () => {
	it("parses @article, @inproceedings, @book, and @misc with nested braces, quotes, Japanese titles, and CRLF", () => {
		const bib = [
			"% Bibliography fixture",
			"@comment{ignored block}",
			"",
			"@article{smith2025,",
			"  author = {Smith, John and Doe, Jane},",
			"  title = {Programmable {Docs as Code} with {HTML} and {JavaScript}},",
			"  journal = \"Journal of Document Engineering\",",
			"  year = 2025,",
			"}",
			"",
			"@inproceedings{yamada2026,",
			"  author = {山田 太郎 and 佐藤 花子},",
			"  title = {{pfpdf}による日本語組版と可視化},",
			"  booktitle = {情報処理学会シンポジウム論文集},",
			"  year = {2026},",
			"}",
			"",
			"@book{knuth1984,",
			"  author = \"Donald E. Knuth\",",
			"  title = \"The {\\TeX}book\",",
			"  publisher = {Addison-Wesley},",
			"  year = {1984}",
			"}",
			"",
			"@misc{vivliostyle,",
			"  author = {Vivliostyle Foundation},",
			"  title = {Vivliostyle CLI},",
			"  howpublished = {https://vivliostyle.org},",
			"  year = 2024",
			"}",
		].join("\r\n");

		const entries = parseBibtex(bib);
		expect(entries).toHaveLength(4);

		expect(entries[0]).toMatchObject({
			key: "smith2025",
			type: "article",
			author: "Smith, John and Doe, Jane",
			title: "Programmable Docs as Code with HTML and JavaScript",
			venue: "Journal of Document Engineering",
			year: "2025",
			line: 4,
		});

		expect(entries[1]).toMatchObject({
			key: "yamada2026",
			type: "inproceedings",
			author: "山田 太郎 and 佐藤 花子",
			title: "pfpdfによる日本語組版と可視化",
			venue: "情報処理学会シンポジウム論文集",
			year: "2026",
			line: 11,
		});

		expect(entries[2]).toMatchObject({
			key: "knuth1984",
			type: "book",
			venue: "Addison-Wesley",
			year: "1984",
			line: 18,
		});
		expect(entries[2]?.fields.publisher).toBe("Addison-Wesley");

		expect(entries[3]).toMatchObject({
			key: "vivliostyle",
			type: "misc",
			venue: "https://vivliostyle.org",
			year: "2024",
			line: 25,
		});
	});

	it("handles @string macros and # concatenation", () => {
		const bib = [
			"@string{conf = \"Proceedings of ICSE\"}",
			"@inproceedings{concat2025,",
			"  author = {Alice},",
			"  title = \"Part 1: \" # {Part 2},",
			"  booktitle = conf,",
			"  year = 2025",
			"}",
		].join("\n");

		const entries = parseBibtex(bib);
		expect(entries).toHaveLength(1);
		expect(entries[0]?.title).toBe("Part 1: Part 2");
		expect(entries[0]?.venue).toBe("Proceedings of ICSE");
	});
});

describe("formatBibEntry", () => {
	it("formats complete and partial bibliography entries cleanly without stray punctuation", () => {
		const full = formatBibEntry({
			key: "smith2025",
			type: "article",
			author: "Smith, John and Doe, Jane",
			title: "Programmable Docs as Code",
			venue: "Journal of Document Engineering",
			year: "2025",
			fields: {
				author: "Smith, John and Doe, Jane",
				title: "Programmable Docs as Code",
				journal: "Journal of Document Engineering",
				year: "2025",
			},
			line: 1,
		});

		expect(full).toContain("Smith, John");
		expect(full).toContain("Doe, Jane");
		expect(full).toContain("Programmable Docs as Code");
		expect(full).toContain("Journal of Document Engineering");
		expect(full).toContain("2025");
		expect(full).not.toContain("..");

		const minimal = formatBibEntry({
			key: "note1",
			type: "misc",
			title: "Standalone Specification",
			fields: { title: "Standalone Specification" },
			line: 1,
		});
		expect(minimal).toContain("Standalone Specification");
		expect(minimal).not.toMatch(/undefined|null|\(\)|,\s*,/);
	});
});
