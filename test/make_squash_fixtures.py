"""Exports Squash TM de test : cas de test (TEST_CASES + LINK_REQ_TC) et exigences (REQUIREMENT)."""
import os
import openpyxl

D = os.path.join(os.path.dirname(__file__), 'fixtures', 'squash')
os.makedirs(D, exist_ok=True)

def sheet(wb, name, rows):
    ws = wb.create_sheet(name)
    for r in rows:
        ws.append(r)

wb = openpyxl.Workbook()
wb.remove(wb.active)
sheet(wb, 'TEST_CASES', [
    ['PROJECT_ID', 'PROJECT_NAME', 'TC_PATH', 'TC_NUM', 'TC_ID', 'TC_REFERENCE', 'TC_NAME', 'TC_WEIGHT', 'TC_NATURE', 'TC_TYPE', 'TC_STATUS', 'TC_DESCRIPTION'],
    [3, 'Navigation', '/Navigation/Recette/Calcul de route', 1, 101, 'TC-101', 'Calcul de route', 'HIGH', 'NAT_FUNCTIONAL_TESTING', 'TYP_COMPLIANCE_TESTING', 'APPROVED', 'Vérifie le calcul'],
    [3, 'Navigation', '/Navigation/Recette/TC-102 Guidage', 2, 102, '', 'TC-102 Guidage', 'MEDIUM', '', '', 'APPROVED', ''],
    [3, 'Navigation', '/Navigation/Recette/Chiffrement \\/ stockage', 3, 103, 'TC-103', 'Chiffrement / stockage', 'HIGH', '', '', 'UNDER_REVIEW', ''],
    [3, 'Navigation', '/Navigation/Recette/Sans exigence', 4, 104, 'TC-104', 'Sans exigence', 'LOW', '', '', 'WORK_IN_PROGRESS', ''],
])
sheet(wb, 'STEPS', [['TC_OWNER_PATH', 'TC_STEP_NUM', 'TC_STEP_ACTION', 'TC_STEP_EXPECTED_RESULT'], ['/Navigation/Recette/Calcul de route', 1, 'Saisir SYS-999', 'OK']])
sheet(wb, 'PARAMETERS', [['TC_OWNER_PATH', 'TC_PARAM_NAME']])
sheet(wb, 'DATASETS', [['TC_OWNER_PATH', 'TC_DATASET_NAME']])
sheet(wb, 'LINK_REQ_TC', [
    ['REQ_PATH', 'REQ_VERSION_NUM', 'TC_PATH'],
    ['/Navigation/SRS/SRS-NAV-001 Algorithme de routage', 2, '/Navigation/Recette/Calcul de route'],
    ['/Navigation/SDD/SDD-NAV-001 RouteEngine', 1, '/Navigation/Recette/Calcul de route'],
    ['/Navigation/SDD/Guidage vocal', 1, '/Navigation/Recette/TC-102 Guidage'],
    ['/Navigation/SDD/Stockage chiffré', 3, '/Navigation/Recette/Chiffrement \\/ stockage'],
    ['/Navigation/SDD/Exigence inconnue', 1, '/Navigation/Recette/Calcul de route'],
])
wb.save(os.path.join(D, 'test-case-export-20261210_101500.xlsx'))

wb = openpyxl.Workbook()
wb.remove(wb.active)
sheet(wb, 'REQUIREMENT', [
    ['PROJECT_ID', 'PROJECT_NAME', 'REQ_PATH', 'REQ_NUM', 'REQ_ID', 'REQ_VERSION_NUM', 'REQ_VERSION_ID', 'REQ_VERSION_REFERENCE', 'REQ_VERSION_NAME', 'REQ_VERSION_CRITICALITY'],
    [3, 'Navigation', '/Navigation/SDD/Guidage vocal', 1, 11, 1, 21, 'SDD-NAV-002', 'Guidage vocal', 'MAJOR'],
    [3, 'Navigation', '/Navigation/SDD/Stockage chiffré', 2, 12, 3, 23, 'SDD-NAV-004', 'Stockage chiffré', 'CRITICAL'],
])
sheet(wb, 'LINK_REQ_REQ', [['REQ_PATH', 'REQ_VERSION_NUM', 'RELATED_REQ_PATH', 'RELATED_REQ_VERSION_NUM']])
wb.save(os.path.join(D, 'requirement-export-20261210_101500.xlsx'))
print('Exports Squash générés dans', D)

# Squash exporte par défaut au format Excel 97-2003 (.xls) : versions .xls produites par LibreOffice
#   soffice --headless --convert-to xls --outdir test/fixtures/squash test/fixtures/squash/*.xlsx
