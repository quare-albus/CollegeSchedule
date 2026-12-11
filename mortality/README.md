# Mortality — Voice to Excel

Mobile-first, installable continuous voice dictation into an editable spreadsheet.

- Import `.xlsx`, `.xls`, or `.csv` workbooks.
- Select any worksheet and work with any number of columns.
- Say **Tab** or **Next** to advance one cell; the cursor wraps to the next row.
- All other words are dictated as cell content.
- Add rows or columns, edit cells, and export an `.xlsx` workbook.
- Drafts are saved in browser IndexedDB where available.

## Hosting

Cloudflare Pages project: `mortality`

Repository: `quare-albus/CollegeSchedule`

Pages root directory: `mortality`

Build command: none

Output directory: `.`

Custom domain: `mortality.drgopi.in`

## Notes

Speech recognition uses the browser Web Speech API and may require an internet connection or send audio to the browser speech provider. Review all dictated data before use. The current worksheet is exported as cell values; formatting in the edited worksheet may not be retained. Other worksheets are preserved.
