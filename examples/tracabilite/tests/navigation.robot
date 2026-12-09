*** Settings ***
Documentation     Tests du module de navigation
Test Tags         navigation

*** Test Cases ***
TC-001 Calcul d'itinéraire nominal
    [Documentation]    Vérifie SDD-NAV-001 (RouteEngine) et SRS-NAV-001/2.
    [Tags]    smoke
    Calculer Itinéraire    Paris    Lyon
    Durée Inférieure À    1 s

TC-002 Fusion GNSS odométrie
    [Documentation]    Vérifie SDD-NAV-002.
    ...    Roulage de 2 h sur le circuit de référence.
    Rouler    2 h
    Erreur Inférieure À    3 m

TC-003 Performance du routage (ancienne version)
    [Documentation]    Vérifie SRS-NAV-001/1 et SDD-NAV-002.
    Calculer Itinéraire    Paris    Marseille

TC-004 Paquets cartographiques signés
    [Documentation]    Vérifie SDD-NAV-099.
    Installer Paquet    carte.pkg

*** Keywords ***
Calculer Itinéraire
    [Arguments]    ${depart}    ${arrivee}
    Log    ${depart} → ${arrivee}
