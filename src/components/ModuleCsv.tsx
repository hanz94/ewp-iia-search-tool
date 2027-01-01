import { useEffect, useRef, useState } from 'react';
import '../App.css';
import { Box, TextField, Typography } from '@mui/material';
import * as alasql from 'alasql';
import * as XLSX from 'xlsx-js-style';
import { useThemeContext } from '../contexts/ThemeContext';
import { heiConfig } from '../contexts/heiConfig';
import Autocomplete from '@mui/material/Autocomplete';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableContainer from '@mui/material/TableContainer';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import Paper from '@mui/material/Paper';
import DownloadIcon from '@mui/icons-material/Download';
import IconButton from '@mui/material/IconButton';
import Tooltip from '@mui/material/Tooltip';
import FilterAltIcon from '@mui/icons-material/FilterAlt';
import { useModuleCsvContext } from '../contexts/ModuleCsvContext';
import { useTranslation } from 'react-i18next';
import { Trans } from 'react-i18next';
import ModuleCsvDetailsBtn from './ModuleCsvDetailsBtn';
import { REVERSE_PROXY_URL } from './ReverseProxyConfig';

alasql.utils.isBrowserify = false;
alasql.utils.global.XLSX = XLSX;

const requiredBulkColumns = [
  'partner_1_ec', 'partner_2_ec', 'partner_1_hei_name', 'partner_2_hei_name',
  'partner_1_hei_id', 'partner_2_hei_id', 'iia_status', 'coop_cond_type',
  'coop_cond_sending_hei_id', 'coop_cond_eqf', 'coop_cond_blended_mobility',
  'coop_cond_total_people', 'coop_cond_subject_area', 'coop_cond_subject_area_clarification',
  'coop_cond_language', 'coop_cond_academic_year_start', 'coop_cond_academic_year_end',
];

const createBulkFile = (base64: string) => {
  if (typeof base64 !== 'string' || !base64.trim()) throw new Error('Missing bulk CSV');

  const binaryString = atob(base64);
  const bytes = new Uint8Array(binaryString.length);
  for (let i = 0; i < binaryString.length; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }

  const csvText = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const cleanedCsv = csvText.replace(/^sep=.*\r?\n/, '');
  if (!cleanedCsv.trim()) throw new Error('Empty bulk CSV');
  return new File([cleanedCsv], 'iias.csv', { type: 'text/csv' });
};

const readFile = (file: File) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result as string);
  reader.onerror = () => reject(reader.error || new Error('File read failed'));
  reader.onabort = () => reject(new Error('File read aborted'));
  reader.readAsBinaryString(file);
});

function ModuleCsv() {

  const { t } = useTranslation();
  const { dataGridTableHeight, trimRows, rowWithColumnNames } = useThemeContext();

  const { data, setData, originalData, setOriginalData, slicedData, setSlicedData, alasqlQuery, setAlasqlQuery, alasqlQueryBefore, setAlasqlQueryBefore, alasqlQuerySource, setAlasqlQuerySource, alasqlQueryAfter, setAlasqlQueryAfter, inputFileValue, setInputFileValue, currentWorkbook, setCurrentWorkbook, availableWorkSheets, setAvailableWorkSheets, currentWorksheet, setCurrentWorksheet, availableColumns, setAvailableColumns, currentGroupByColumn, setCurrentGroupByColumn, useGroupBy, setUseGroupBy, erasmusCodes, setErasmusCodes, institutionNames, setInstitutionNames, selectedErasmusCode, setSelectedErasmusCode, selectedInstitutionName, setSelectedInstitutionName, dataFiltered, setDataFiltered, lastUpdate, alasqlRemoveDataAfterFirstEmptyRow, handleDownloadXLSX, filters } = useModuleCsvContext();

  const { pendingBulk, setPendingBulk, isBulkLoading, setIsBulkLoading, setBulkError, replaceBulk } = useModuleCsvContext();
  const [latestBulkKey, setLatestBulkKey] = useState('');
  // Compare DD-MM-YYYY HH:mm:ss timestamps in chronological order.
  const bulkKey = (time: string) => time.replace(/^(\d{2})-(\d{2})-(\d{4}) /, '$3-$2-$1 ');
  const initialLoad = useRef<AbortController | null>(null);
  const activeUrl = useRef('');
  const preparedQuery = useRef('');

  const trimGroupedRows = useGroupBy && Object.is(trimRows, 'true');

  const queryRows = async (before: string, source: string, after: string): Promise<any[]> => {
    if (trimGroupedRows) {
      const rows = await alasql.promise('SELECT * ' + source);
      return alasql.promise(before + ' FROM ? ' + after, [alasqlRemoveDataAfterFirstEmptyRow(rows)]);
    }
    return alasql.promise(before + ' ' + source + ' ' + after);
  };

  // Prepare all derived lists before changing the displayed dataset.
  const prepareRows = async (result: any[]) => {
    const [codes, institutions] = await Promise.all([
      alasql.promise('SELECT DISTINCT [CSVTH_ERASMUS_CODE] FROM ? WHERE [CSVTH_STATUS] != "CSVTD_DRAFT" ORDER BY [CSVTH_ERASMUS_CODE]', [result]),
      alasql.promise('SELECT DISTINCT [CSVTH_INSTITUTION_NAME] FROM ? WHERE [CSVTH_STATUS] != "CSVTD_DRAFT" ORDER BY [CSVTH_INSTITUTION_NAME]', [result]),
    ]);
    const firstEmptyRowIndex = trimGroupedRows ? -1 : result.findIndex(obj => Object.keys(obj).length === 0);
    return {
      result,
      sliced: firstEmptyRowIndex === -1 ? result : result.slice(0, firstEmptyRowIndex),
      codes: codes.map((item: any) => item.CSVTH_ERASMUS_CODE),
      names: institutions.map((item: any) => item.CSVTH_INSTITUTION_NAME),
    };
  };

  const applyRows = (rows: Awaited<ReturnType<typeof prepareRows>>, timestamp?: string) => {
    setSlicedData(rows.sliced);
    setErasmusCodes(rows.codes);
    setInstitutionNames(rows.names);
    if (timestamp) {
      replaceBulk(rows.result, timestamp);
      return;
    }

    setData(rows.result);
    const activeCount = filters.filter(f => f.active).length;
    if (activeCount > 0) {
      setOriginalData(prev => ({ ...prev, [`f${activeCount}`]: rows.result }));
    }
  };

  // The initial query already completed in handleFileChange.
  useEffect(() => {
    if (!activeUrl.current || !inputFileValue || !alasqlQuery) return;
    if (preparedQuery.current === alasqlQuery) {
      preparedQuery.current = '';
      return;
    }

    const url = activeUrl.current;
    let cancelled = false;
    queryRows(alasqlQueryBefore, alasqlQuerySource, alasqlQueryAfter)
      .then(prepareRows)
      .then(rows => {
        if (!cancelled && activeUrl.current === url) applyRows(rows);
      })
      .catch(error => {
        if (cancelled || activeUrl.current !== url) return;
        console.error('Error fetching data:', error);
        setData([]);
      });
    return () => { cancelled = true; };
  }, [alasqlQuery, useGroupBy, trimRows]);

  //merge AlaSQL query
  useEffect(() => {
    if (alasqlQueryBefore && alasqlQuerySource && alasqlQueryAfter) {
      setAlasqlQuery(alasqlQueryBefore + ' ' + alasqlQuerySource + ' ' + alasqlQueryAfter);
    } else {
      setAlasqlQuery(''); // Reset only if something is missing
    }
  }, [alasqlQueryBefore, alasqlQuerySource, alasqlQueryAfter]);

  //Change current worksheet
  useEffect(() => {
    if (inputFileValue && currentWorkbook && alasqlQuerySource) {

      // Get the current worksheet range
      let newCurrentWorksheetRange = currentWorkbook.Sheets[currentWorksheet]?.["!ref"];
      if (!newCurrentWorksheetRange) return;

      //Replace A1 with A + rowWithColumnNames
      newCurrentWorksheetRange = newCurrentWorksheetRange.replace(/A(.*?):/, `A${rowWithColumnNames}:`);

      // Use RegExp to find and replace the sheetid value
      let updatedSource = alasqlQuerySource.replace(
        /{sheetid: "(.*?)", autoExt: false/,
        `{sheetid: "${currentWorksheet}", autoExt: false`
      );

      // Use RegExp to find and replace the range value
      updatedSource = updatedSource.replace(
        /range: "(.*?)"/,
        `range: "${newCurrentWorksheetRange}"`
      );

      updateAvailableColumns(currentWorkbook, currentWorksheet, newCurrentWorksheetRange);
      setAlasqlQuerySource(updatedSource);
    }
  }, [currentWorksheet, rowWithColumnNames]);

  //Group by
  //   useEffect(() => {
  //     if (!inputFileValue) {
  //       return;
  //     }
  //     if (inputFileValue && useGroupBy && currentGroupByColumn) {
  //       setAlasqlQueryBefore(`SELECT [${currentGroupByColumn}], COUNT(*)`);
  //       setAlasqlQueryAfter(`WHERE [${currentGroupByColumn}] IS NOT NULL GROUP BY [${currentGroupByColumn}]`);
  //     }
  //     else {
  //       setAlasqlQueryBefore('SELECT *');
  //       setAlasqlQueryAfter('');
  //     }
  // }, [useGroupBy, currentGroupByColumn]);

  //Trim the first empty row and all rows below
  // useEffect(() => {

  //   if (inputFileValue && trimRows === 'true') {
  //     setData(slicedData);
  //   }
  //   else if (inputFileValue && trimRows !== 'true') {
  //     setData(originalData);
  //   }

  // }, [originalData, slicedData, trimRows]);

  const loadBulk = async (signal: AbortSignal, stem?: string) => {
    setIsBulkLoading(true);
    setBulkError(null);
    try {
      const expected = stem?.replace('_', ' ').replace(/ (\d{2})-(\d{2})-(\d{2})$/, ' $1:$2:$3');
      if (stem !== undefined) {
        if (!/^\d{2}-\d{2}-\d{4}_\d{2}-\d{2}-\d{2}$/.test(stem)) throw new Error('Invalid archive stem');
        if (expected === lastUpdate) return;
      }

      const path = stem ? `/bulk/fetch/${stem}` : '/iia/bulk/json';
      const response = await fetch(REVERSE_PROXY_URL + path, { signal });
      if (!response.ok) throw new Error(`HTTP error: ${response.status}`);
      const payload = await response.json();
      signal.throwIfAborted();
      const timestamp = stem ? payload.NEW_BULK_CSV_LAST_UPDATE : payload.BULK_CSV_LAST_UPDATE;
      if (typeof timestamp !== 'string' || !timestamp.trim()) throw new Error('Missing bulk timestamp');
      if (stem && timestamp !== expected) throw new Error('Unexpected archive timestamp');

      const file = createBulkFile(stem ? payload.NEW_BULK_CSV : payload.BULK_CSV);
      await handleFileChange(file, signal, timestamp);
      if (!signal.aborted) {
        const key = bulkKey(timestamp);
        setLatestBulkKey(previous => key > previous ? key : previous);
      }
    } catch (error) {
      if (!signal.aborted) {
        setBulkError(error instanceof Error ? error.message : 'Error loading bulk data');
        console.error('Error loading bulk data:', error);
      }
    } finally {
      if (!signal.aborted) {
        setPendingBulk(null);
        setIsBulkLoading(false);
      }
    }
  };

  // Clearing a historical request must never trigger a reload of the global bulk.
  useEffect(() => {
    // The provider retains the last file across module switches, but its URL was revoked.
    // Keep that dataset queryable even if refreshing the global bulk fails.
    if (inputFileValue && alasqlQuerySource) {
      activeUrl.current = URL.createObjectURL(inputFileValue);
      const source = alasqlQuerySource.replace(/blob:[^"]+/, activeUrl.current);
      preparedQuery.current = alasqlQueryBefore + ' ' + source + ' ' + alasqlQueryAfter;
      setAlasqlQuerySource(source);
    }

    const controller = new AbortController();
    initialLoad.current = controller;
    loadBulk(controller.signal);
    return () => {
      controller.abort();
      setPendingBulk(null);
      setIsBulkLoading(false);
      if (activeUrl.current) URL.revokeObjectURL(activeUrl.current);
      activeUrl.current = '';
    };
  }, []);

  useEffect(() => {
    if (pendingBulk === null) return;
    initialLoad.current?.abort();
    const controller = new AbortController();
    loadBulk(controller.signal, pendingBulk);
    return () => {
      controller.abort();
      setIsBulkLoading(false);
    };
  }, [pendingBulk]);

  //CSV TABLE - COLUMNS VISIBLE IN TABLE
  const visibleColumns = ['CSVTH_MOBILITY_TYPE', 'CSVTH_NUMBER_OF_MOBILITIES', 'CSVTH_SUBJECT_AREA', 'CSVTH_SUBJECT_AREA_DESCRIPTION', 'CSVTH_OPTIONS'];

  //watch for changes: selectedErasmusCode, selectedInstitutionName
  useEffect(() => {
    const url = activeUrl.current;
    let cancelled = false;
    if (selectedErasmusCode && selectedInstitutionName) {
      alasql.promise(
        'SELECT *, CSVTH_OPTIONS FROM ? WHERE [CSVTH_ERASMUS_CODE] = ? AND [CSVTH_STATUS] != "CSVTD_DRAFT"',
        [data, selectedErasmusCode]
      ).then((result) => {
        if (cancelled || activeUrl.current !== url) return;
        // Reorder keys so CSVTH_OPTIONS is last
        const reordered = result.map(row => {
          const { CSVTH_OPTIONS, ...rest } = row;
          return { ...rest, CSVTH_OPTIONS }; // put it at the end
        });
        setDataFiltered(reordered);
      });

    }
    return () => { cancelled = true; };
  }, [selectedErasmusCode, selectedInstitutionName, data]);

  const handleFileChange = async (file: File, signal: AbortSignal, timestamp: string) => {
    const fileExtension = file.name.split('.').pop()?.toLowerCase();
    if (fileExtension !== 'csv' && fileExtension !== 'xls' && fileExtension !== 'xlsx') {
      throw new Error('Invalid file type! Please upload a CSV, XLS, or XLSX file.');
    }

    const binary = await readFile(file);
    signal.throwIfAborted();
    const workbook = XLSX.read(binary, { type: 'binary' });
    const defaultSheetName = workbook.SheetNames[workbook.SheetNames.length - 1];
    const range = workbook.Sheets[defaultSheetName]?.['!ref'];
    if (!range) throw new Error('Missing worksheet or empty range');
    const defaultWorksheetRange = range.replace('A1', `A${rowWithColumnNames}`);

    const columns = getColumns(workbook, defaultSheetName, defaultWorksheetRange);
    if (!requiredBulkColumns.every(column => columns.includes(column))) {
      throw new Error('Missing required bulk columns');
    }

    const tmppath = URL.createObjectURL(file);
    const before = `SELECT ROWNUM() AS id, CASE WHEN [partner_1_ec] = "${heiConfig.thisHeiEC}" THEN [partner_2_ec] ELSE [partner_1_ec] END AS CSVTH_ERASMUS_CODE, CASE WHEN [partner_1_hei_name] = "${heiConfig.thisHeiNameCsv}" THEN [partner_2_hei_name] ELSE [partner_1_hei_name] END AS CSVTH_INSTITUTION_NAME, CASE WHEN [coop_cond_type] = "staff_teachers" AND [coop_cond_sending_hei_id] = "${heiConfig.thisHeiDomain}" THEN "CSVTD_OUTGOING_STA" WHEN [coop_cond_type] = "staff_teachers" AND [coop_cond_sending_hei_id] != "${heiConfig.thisHeiDomain}" THEN "CSVTD_INCOMING_STA" WHEN [coop_cond_type] = "staff_training" AND [coop_cond_sending_hei_id] = "${heiConfig.thisHeiDomain}" THEN "CSVTD_OUTGOING_STT" WHEN [coop_cond_type] = "staff_training" AND [coop_cond_sending_hei_id] != "${heiConfig.thisHeiDomain}" THEN "CSVTD_INCOMING_STT" WHEN [coop_cond_type] = "student_studies" AND [coop_cond_sending_hei_id] = "${heiConfig.thisHeiDomain}" THEN "CSVTD_OUTGOING_SMS" WHEN [coop_cond_type] = "student_studies" AND [coop_cond_sending_hei_id] != "${heiConfig.thisHeiDomain}" THEN "CSVTD_INCOMING_SMS" WHEN [coop_cond_type] = "student_traineeship" AND [coop_cond_sending_hei_id] = "${heiConfig.thisHeiDomain}" THEN "CSVTD_OUTGOING_SMT" WHEN [coop_cond_type] = "student_traineeship" AND [coop_cond_sending_hei_id] != "${heiConfig.thisHeiDomain}" THEN "CSVTD_INCOMING_SMT" END AS CSVTH_MOBILITY_TYPE, CASE WHEN [coop_cond_eqf] IS NOT NULL AND [coop_cond_eqf] != "" THEN CAST([coop_cond_eqf] AS STRING) WHEN ([coop_cond_eqf] IS NULL OR [coop_cond_eqf] = "") AND [coop_cond_type] LIKE "staff%" THEN "CSVTD_NOT_APPLICABLE" ELSE "CSVTD_NULL" END AS CSVTH_EQF, CASE WHEN [coop_cond_blended_mobility] = "YES" THEN "CSVTD_YES" WHEN [coop_cond_blended_mobility] = "NO" THEN "CSVTD_NO" ELSE "CSVTD_NOT_APPLICABLE" END AS CSVTH_BLENDED, [coop_cond_total_people] AS CSVTH_NUMBER_OF_MOBILITIES, CASE WHEN [iia_status] = "approved-by-all" THEN "CSVTD_APPROVED_BY_ALL" WHEN [iia_status] = "approved" AND [partner_1_hei_id] = "${heiConfig.thisHeiDomain}" THEN "CSVTD_WAITING_FOR_THEIR_SIGNATURE" WHEN [iia_status] = "approved" AND [partner_1_hei_id] != "${heiConfig.thisHeiDomain}" THEN "CSVTD_WAITING_FOR_OUR_SIGNATURE" WHEN [iia_status] = "submitted" AND [partner_1_hei_id] = "${heiConfig.thisHeiDomain}" THEN "CSVTD_BEING_VERIFIED_BY_THEM" WHEN [iia_status] = "submitted" AND [partner_1_hei_id] != "${heiConfig.thisHeiDomain}" THEN "CSVTD_BEING_VERIFIED_BY_US" WHEN [iia_status] = "draft" THEN "CSVTD_DRAFT" END AS CSVTH_STATUS, CASE WHEN [coop_cond_subject_area] IS NULL OR [coop_cond_subject_area] = "" THEN "CSVTD_NULL" WHEN [coop_cond_subject_area] LIKE "%,%" OR [coop_cond_subject_area] LIKE "0%" THEN [coop_cond_subject_area] WHEN CAST([coop_cond_subject_area] AS INT) IN (1000, 1010, 1011, 1012, 1013, 1014, 1015, 1019, 1020, 1021, 1022, 1029, 1030, 1031, 1032, 1039, 1040, 1041, 1049, 1088) THEN [coop_cond_subject_area] ELSE "0" + [coop_cond_subject_area] END AS CSVTH_SUBJECT_AREA, CASE WHEN [coop_cond_subject_area_clarification] IS NULL OR [coop_cond_subject_area_clarification] = "" THEN "CSVTD_NULL" ELSE [coop_cond_subject_area_clarification] END AS CSVTH_SUBJECT_AREA_DESCRIPTION, CASE WHEN [coop_cond_language] IS NULL OR [coop_cond_language] = "" THEN "CSVTD_NULL" ELSE [coop_cond_language] END AS CSVTH_LANGUAGE_REQUIREMENTS, [coop_cond_academic_year_start] AS CSVTH_FROM, [coop_cond_academic_year_end] AS CSVTH_TO, CASE WHEN [partner_1_hei_id] = "${heiConfig.thisHeiDomain}" THEN [partner_2_hei_id] ELSE [partner_1_hei_id] END AS CSVTH_PARTNER_WWW
`;
    const source = `FROM ${fileExtension}("${tmppath}", {separator: ";", sheetid: "${defaultSheetName}", autoExt: false, range: "${defaultWorksheetRange}"})`;
    const after = 'ORDER BY CSVTH_ERASMUS_CODE';

    try {
      const result = await queryRows(before, source, after);
      signal.throwIfAborted();
      if (!Array.isArray(result) || !result.some(row => row.CSVTH_ERASMUS_CODE && row.CSVTH_INSTITUTION_NAME)) {
        throw new Error('No usable bulk rows');
      }
      const rows = await prepareRows(result);
      signal.throwIfAborted();

      const previousUrl = activeUrl.current;
      activeUrl.current = tmppath;
      setAvailableColumns(columns);
      setCurrentGroupByColumn(columns[0]);
      setCurrentWorkbook(workbook);
      setAvailableWorkSheets(workbook.SheetNames);
      setCurrentWorksheet(defaultSheetName);
      setInputFileValue(file);

      preparedQuery.current = before + ' ' + source + ' ' + after;
      setAlasqlQueryBefore(before);
      setAlasqlQuerySource(source);
      setAlasqlQueryAfter(after);
      setAlasqlQuery(preparedQuery.current);
      applyRows(rows, timestamp);
      if (previousUrl) URL.revokeObjectURL(previousUrl);
    } catch (error) {
      URL.revokeObjectURL(tmppath);
      throw error;
    }
  };

  const getColumns = (workbook: XLSX.WorkBook, sheetName: string, range: string) => {
    const worksheet = workbook.Sheets[sheetName];
    const sheetRange = XLSX.utils.decode_range(range);
    // const sheetRange = XLSX.utils.decode_range(worksheet["!ref"]);

    // Extract column headers (first row values)
    const columnHeaders = [];
    for (let colIndex = sheetRange.s.c; colIndex <= sheetRange.e.c; colIndex++) {
      const cellAddress = XLSX.utils.encode_cell({ r: rowWithColumnNames - 1, c: colIndex }); // Get the cell address in the first row
      const cellValue = worksheet[cellAddress]?.v; // Retrieve the cell's value
      if (cellValue) columnHeaders.push(String(cellValue));
    }

    return columnHeaders;
  };

  const updateAvailableColumns = (workbook: XLSX.WorkBook, sheetName: string, range: string) => {
    const columnHeaders = getColumns(workbook, sheetName, range);
    setAvailableColumns(columnHeaders); // Set the available columns
    setCurrentGroupByColumn(columnHeaders[0]); // Default group by column - first column
  };

  return (
    <Box>
      {erasmusCodes.length > 0 && institutionNames.length > 0 && data.length > 0 && (
        <>

          {/* AUTOCOMPLETE - ERASMUS CODE */}
          <Autocomplete
            disablePortal
            disabled={isBulkLoading}
            value={selectedErasmusCode}
            options={erasmusCodes}
            sx={{ width: 300 }}
            renderInput={(params) => <TextField {...params} label={t('ERASMUS_CODE')} />}
            onChange={(e, value) => {
              const url = activeUrl.current;
              setSelectedErasmusCode(value ? value : null)
              if (value) {
                //find matching institution name
                alasql.promise(`SELECT DISTINCT [CSVTH_INSTITUTION_NAME] FROM ? WHERE [CSVTH_ERASMUS_CODE] = ?`, [data, value]).then((result) => {
                  if (activeUrl.current !== url) return;
                  if (result.length > 0) {
                    setSelectedInstitutionName(() => result[0]['CSVTH_INSTITUTION_NAME']);
                  }
                  else {
                    setSelectedInstitutionName(() => null);
                  }
                })
              }
              else {
                setSelectedInstitutionName(() => null);
              }
            }}
          />

          {/* AUTOCOMPLETE - INSTITUTION NAME */}
          <Autocomplete
            disablePortal
            disabled={isBulkLoading}
            value={selectedInstitutionName}
            options={institutionNames}
            sx={{ minWidth: 500 }}
            renderInput={(params) => <TextField {...params} label={t('INSTITUTION_NAME')} />}
            onChange={(e, value) => {
              const url = activeUrl.current;
              setSelectedInstitutionName(value ? value : null);
              if (value) {
                // find matching Erasmus code
                alasql.promise(`SELECT DISTINCT [CSVTH_ERASMUS_CODE] FROM ? WHERE [CSVTH_INSTITUTION_NAME] = ?`, [data, value]).then((result) => {
                  if (activeUrl.current !== url) return;
                  if (result.length > 0) {
                    setSelectedErasmusCode(() => result[0]['CSVTH_ERASMUS_CODE']);
                  } else {
                    setSelectedErasmusCode(() => null);
                  }
                });
              } else {
                setSelectedErasmusCode(() => null);
              }
            }}
          />
        </>
      )}

      {/* IF AUTOCOMPLETE EMPTY */}
      {erasmusCodes.length > 0 && institutionNames.length > 0 && !selectedErasmusCode && !selectedInstitutionName && (
        <>
          {/* SHOW ACTIVE FILTERS COUNTER (if any) */}
          {filters.filter(f => f.active).length > 0 && (
            <>
              <Box sx={{ display: 'flex', justifyContent: 'center' }}>
                <FilterAltIcon sx={{ fontSize: '1.13rem', mt: 0.26, mr: 0.23 }} />
                <Typography component="div" sx={{ fontSize: 12, textAlign: 'center', mt: 0.5, fontWeight: 'bold' }}>
                  {t('CSV_ACTIVE_FILTERS')}: {filters.filter(f => f.active).length}
                </Typography>
              </Box>
            </>
          )}
          {/* SHOW HISTORICAL BULK INFO (if selected) */}
          {lastUpdate && bulkKey(lastUpdate) < latestBulkKey && (
            <Typography component="div" sx={{ fontSize: 12, textAlign: 'center', mt: 0.5, fontWeight: 'bold' }}>
              🕒 {t('CSV_HISTORICAL_BULK_INFO', { time: lastUpdate })}
            </Typography>
          )}
          {/* SHOW NUMBER OF PARTNER UNIVERSITIES (reduced if filters active) */}
          <Typography component="div" sx={{ fontSize: 12, textAlign: 'center', mt: 0.5 }}>
            {t('SQL_NUMBER_OF_PARTNER_UNIVERSITIES')}: {erasmusCodes.length}
          </Typography>
          {/* PARTNER UNIVERSITIES NOTE */}
          <Typography component="div" sx={{ fontSize: 12, textAlign: 'center', mt: 0.5 }}>
            {t('SQL_NUMBER_OF_PARTNER_UNIVERSITIES_NOTE')}
          </Typography>

          {/* DOWNLOAD XLSX BUTTON */}
          <Tooltip title={
            <Box sx={{ textAlign: 'center' }}>
              <Typography variant="body2" sx={{ fontSize: 11 }}>
                {t('SQL_DOWNLOAD')} {t('SQL_XLSX_FILENAME')}<br />
                {t('LAST_UPDATE')}: {lastUpdate}
              </Typography>
            </Box>
          }>
            <IconButton sx={{ mt: 0.3 }} onClick={() => handleDownloadXLSX(data, t)}>
              <DownloadIcon />
            </IconButton>
          </Tooltip>
        </>
      )}

      {/* IF AUTOCOMPLETE SELECTED */}
      {(selectedErasmusCode || selectedInstitutionName) && dataFiltered.length > 0 && (
        <>
          <Typography sx={{ fontSize: 12, textAlign: 'center', mt: 1 }}>
            <b>{t('THIS_INSTITUTION_NAME')}&nbsp;({t('THIS_INSTITUTION_EC')})&nbsp;</b>
            <Trans
              i18nKey="CSV_INSTITUTION_HAS_IIA_WITH_PARTNER"
              values={{
                partner: `${selectedInstitutionName?.replace(/ /g, '\u00A0')} (${selectedErasmusCode?.replace(/ /g, '\u00A0')})`
              }}
              components={{ b: <b /> }}
            />
            &nbsp;{t('CSV_IN_SCOPE')}:
          </Typography>

          <Typography sx={{ fontSize: 12, textAlign: 'center', mb: 2 }}>
            ({t('AS_OF', { time: lastUpdate })})
          </Typography>
          <TableContainer
            component={Paper}
            sx={{ maxHeight: dataGridTableHeight + 'px', overflow: 'auto' }}
          >
            <Table size="small">
              <TableHead>
                <TableRow>
                  {visibleColumns.map((key) => (
                    <TableCell
                      sx={{ fontWeight: 'bold', textAlign: 'center' }}
                      key={key}
                    >
                      {t(key)}
                    </TableCell>
                  ))}
                </TableRow>
              </TableHead>
              <TableBody>
                {dataFiltered.map((row, rowIndex) => (
                  <TableRow key={rowIndex}>
                    {visibleColumns.map((key, colIndex) => (
                      <TableCell key={colIndex} sx={{ textAlign: 'center' }}>
                        {row[key] instanceof Date
                          ? row[key].toLocaleDateString()
                          : row[key]
                            ? String(row[key]).startsWith('CSVTD_')
                              ? t(String(row[key]))
                              : String(row[key])
                            : <ModuleCsvDetailsBtn data={data} rowId={row.id} />}
                      </TableCell>
                    ))}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableContainer>
        </>
      )}

    </Box>
  );
}

export default ModuleCsv;