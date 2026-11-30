const initialTeams = [
            ['ທີມ A1', 'ທີມ A2', 'ທີມ A3', 'ທີມ A4', 'ທີມ A5'],
            ['ທີມ B1', 'ທີມ B2', 'ທີມ B3', 'ທີມ B4', 'ທີມ B5']
        ];
        const legacyFiveTeamPairs = [[0, 1], [2, 3], [0, 2], [1, 4], [3, 4], [0, 3], [1, 2], [0, 4], [1, 3], [2, 4]];
        let data = normalizeData(null);
        let isAdmin = false;
        let isManager = false;
        let canManageCurrent = false;
        let serverReady = false;
        let databaseConfigured = false;
        let adminSetupRequired = false;
        let tournaments = [];
        let tournamentManagers = [];
        let activeTournamentId = null;
        let activeTournamentName = '';
        let editingManagerId = null;
        let csrfToken = '';
        let saveQueue = Promise.resolve();
        const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

        async function apiRequest(action, options = {}, query = {}) {
            const headers = { Accept: 'application/json', ...(options.headers || {}) };
            if (options.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
            const params = new URLSearchParams({ action, ...query });
            const response = await fetch(`api.php?${params}`, {
                ...options,
                headers,
                credentials: 'same-origin'
            });
            let result;
            try {
                result = await response.json();
            } catch {
                throw new Error('The server returned an invalid response.');
            }
            if (!response.ok) throw new Error(result.error || `Request failed (${response.status}).`);
            return result;
        }

        function showServerNotice(message) {
            const notice = document.getElementById('serverNotice');
            notice.textContent = message;
            notice.hidden = false;
        }
        function hideServerNotice() { document.getElementById('serverNotice').hidden = true }
        function setAppPanelsVisible(visible) {
            document.getElementById('tournamentBar').hidden = !visible;
            document.querySelectorAll('main > nav, main > section').forEach(element => element.hidden = !visible);
        }

        function save() {
            if (!serverReady || !canManageCurrent) {
                showServerNotice('You need management access to this tournament before saving changes.');
                return Promise.resolve(false);
            }
            if (!activeTournamentId) {
                showServerNotice('Select a tournament before saving changes.');
                return Promise.resolve(false);
            }
            const savedTournamentId = activeTournamentId;
            const snapshot = JSON.stringify({ ...data, tournamentId: savedTournamentId });
            saveQueue = saveQueue.catch(() => false).then(async () => {
                await apiRequest('state', {
                    method: 'POST',
                    headers: { 'X-CSRF-Token': csrfToken },
                    body: snapshot
                });
                databaseConfigured = true;
                hideServerNotice();
                return true;
            }).catch(error => {
                showServerNotice(`Could not save to the database: ${error.message}`);
                console.error(error);
                return false;
            });
            return saveQueue;
        }

        function normalizeData(saved) {
            if (!saved) return { courtCount: 2, teams: initialTeams.map(group => [...group]), results: {}, ko: {} };
            if (saved.teams && !Array.isArray(saved.teams) && Array.isArray(saved.teams.A) && Array.isArray(saved.teams.B)) {
                const teams = [saved.teams.A.map(String), saved.teams.B.map(String)];
                const results = {};
                if (teams.every(group => group.length === 5)) {
                    teams.forEach((_, groupIndex) => legacyFiveTeamPairs.forEach((__, matchIndex) => {
                        const result = saved.results && saved.results[`r${matchIndex}c${groupIndex}`];
                        if (result) results[groupMatchKey(groupIndex, matchIndex)] = result;
                    }));
                }
                const ko = {};
                if (saved.ko) {
                    if (saved.ko.s1) ko['k0m0'] = saved.ko.s1;
                    if (saved.ko.s2) ko['k0m1'] = saved.ko.s2;
                    if (saved.ko.final) ko['k1m0'] = saved.ko.final;
                    if (saved.ko.third) ko.third = saved.ko.third;
                }
                return { courtCount: Number(saved.courtCount) || 2, teams, results, ko };
            }
            if (!Array.isArray(saved.teams) || !saved.results || typeof saved.results !== 'object') {
                throw new Error('Invalid tournament data');
            }
            const teams = saved.teams.map(group => Array.isArray(group) ? group.map(String) : []);
            const teamCount = teams.reduce((count, group) => count + group.length, 0);
            if (teamCount < 4 || teamCount > 32 || !groupCountsFor(teamCount).includes(teams.length) ||
                teams.some(group => group.length !== teamCount / teams.length)) {
                throw new Error('Invalid tournament configuration');
            }
            const courtCount = Number(saved.courtCount ?? 2);
            if (!Number.isInteger(courtCount) || courtCount < 1 || courtCount > 20) {
                throw new Error('Invalid court count');
            }
            return {
                courtCount,
                teams,
                results: saved.results,
                ko: saved.ko && typeof saved.ko === 'object' ? saved.ko : {}
            };
        }

        function groupMatchKey(groupIndex, matchIndex) { return `g${groupIndex}m${matchIndex}` }
        function groupLabel(groupIndex) { return String.fromCharCode(65 + groupIndex) }
        function groupCountsFor(teamCount) {
            return [1, 2, 4, 8, 16].filter(count => count <= teamCount / 2 && teamCount % count === 0);
        }
        function totalTeamCount() { return data.teams.reduce((count, group) => count + group.length, 0) }
        function matchesForGroup(teamCount) {
            if (teamCount === 5) return legacyFiveTeamPairs;
            const pairs = [];
            for (let first = 0; first < teamCount; first++) {
                for (let second = first + 1; second < teamCount; second++) pairs.push([first, second]);
            }
            return pairs;
        }

        function tab(id) {
            document.querySelectorAll('.panel').forEach(panel => panel.classList.toggle('active', panel.id === id));
            document.querySelectorAll('.tab').forEach(button => button.classList.toggle('active', button.dataset.tab === id));
        }
        document.querySelectorAll('.tab').forEach(button => button.onclick = () => tab(button.dataset.tab));
        function requireAdmin() {
            if (serverReady && isAdmin) return true;
            alert('ກະລຸນາ Login Admin ກ່ອນແກ້ໄຂຂໍ້ມູນ');
            return false;
        }
        function requireEditor() {
            if (serverReady && canManageCurrent) return true;
            alert('ບັນຊີນີ້ບໍ່ມີສິດຈັດການ Tournament ນີ້');
            return false;
        }
        function openAuth() {
            if (!serverReady) {
                showServerNotice('The server database is unavailable. Admin login is disabled.');
                return;
            }
            const setup = adminSetupRequired;
            document.getElementById('authTitle').textContent = setup ? 'ຕັ້ງຄ່າ Admin' : 'Login Admin';
            document.getElementById('authHelp').textContent = setup
                ? 'ສ້າງ Admin ຄົນທຳອິດໂດຍໃຊ້ setup key ທີ່ກຳນົດໄວ້ໃນ config.php'
                : 'ໃສ່ຊື່ ແລະ ລະຫັດບັນຊີ Admin ຫຼື Tournament Manager';
            document.getElementById('setupForm').hidden = !setup;
            document.getElementById('loginForm').hidden = setup;
            document.getElementById('authOverlay').hidden = false;
            document.getElementById(setup ? 'setupUsername' : 'adminUsername').focus();
        }
        function closeAuth() {
            document.getElementById('authOverlay').hidden = true;
            document.getElementById('setupForm').reset();
            document.getElementById('loginForm').reset();
        }
        function updateAuthUi() {
            const signedIn = serverReady && (isAdmin || isManager);
            const canEdit = signedIn && canManageCurrent;
            document.getElementById('authStatus').textContent = !serverReady
                ? 'Server database unavailable'
                : isAdmin ? 'Admin: ຈັດການໄດ້ທຸກ Tournament'
                    : isManager && canEdit ? 'Tournament Manager: ຈັດການລາຍການນີ້ໄດ້'
                        : isManager ? 'Tournament Manager: ເບິ່ງໄດ້ຢ່າງດຽວໃນລາຍການນີ້'
                            : 'ກຳລັງເບິ່ງໄດ້ຢ່າງດຽວ';
            document.getElementById('authButton').hidden = !serverReady || signedIn;
            document.getElementById('logoutButton').hidden = !signedIn;
            document.getElementById('accessNotice').textContent = canEdit
                ? (isAdmin
                    ? 'Admin ສາມາດຈັດການ Tournament ນີ້ໄດ້.'
                    : 'ບັນຊີ Tournament Manager ສາມາດແກ້ໄຂໄດ້ສະເພາະລາຍການທີ່ຖືກມອບໝາຍ.')
                : isManager
                    ? 'ສິດເບິ່ງຢ່າງດຽວໃນລາຍການນີ້. ເລືອກ Tournament ທີ່ Admin ມອບໝາຍໃຫ້.'
                    : 'ສິດຜູ້ເຂົ້າຊົມ: ເບິ່ງຂໍ້ມູນໄດ້ຢ່າງດຽວ. Login ເພື່ອແກ້ໄຂຂໍ້ມູນ.';
            document.querySelectorAll('.admin-only').forEach(element => element.hidden = !isAdmin);
            document.querySelectorAll('.editor-only').forEach(element => element.hidden = !canEdit);
            document.querySelectorAll('#teamGroups input, #teamCountInput, #groupCountInput, #courtCountInput, #scheduleList input, #knockoutRounds input, #third input, #file')
                .forEach(input => input.disabled = !canEdit);
        }
        async function setupAdmin(event) {
            event.preventDefault();
            try {
                const result = await apiRequest('setup', {
                    method: 'POST',
                    headers: { 'X-CSRF-Token': csrfToken },
                    body: JSON.stringify({
                        username: document.getElementById('setupUsername').value.trim(),
                        setupKey: document.getElementById('setupKey').value,
                        password: document.getElementById('newPassword').value,
                        confirmPassword: document.getElementById('confirmPassword').value
                    })
                });
                isAdmin = true;
                isManager = false;
                adminSetupRequired = false;
                csrfToken = result.csrfToken;
                closeAuth();
                await loadDatabaseState(true);
            } catch (error) {
                alert(error.message);
                console.error(error);
            }
        }
        async function loginAdmin(event) {
            event.preventDefault();
            try {
                const result = await apiRequest('login', {
                    method: 'POST',
                    headers: { 'X-CSRF-Token': csrfToken },
                    body: JSON.stringify({
                        username: document.getElementById('adminUsername').value.trim(),
                        password: document.getElementById('adminPassword').value
                    })
                });
                isAdmin = result.role === 'admin';
                isManager = result.role === 'manager';
                csrfToken = result.csrfToken;
                updateAuthUi();
                closeAuth();
                await loadDatabaseState(true);
            } catch (error) {
                alert(error.message);
                console.error(error);
            }
        }
        async function logoutAdmin() {
            if (!serverReady || (!isAdmin && !isManager)) return;
            try {
                const result = await apiRequest('logout', {
                    method: 'POST',
                    headers: { 'X-CSRF-Token': csrfToken },
                    body: '{}'
                });
                isAdmin = false;
                isManager = false;
                canManageCurrent = false;
                csrfToken = result.csrfToken;
                render();
            } catch (error) {
                showServerNotice(`Could not log out: ${error.message}`);
                console.error(error);
            }
        }
        document.getElementById('setupForm').addEventListener('submit', setupAdmin);
        document.getElementById('loginForm').addEventListener('submit', loginAdmin);

        function renderTournamentOptions() {
            const select = document.getElementById('tournamentSelect');
            select.innerHTML = tournaments.map(tournament =>
                `<option value="${tournament.id}">${esc(tournament.name)}${isManager ? (tournament.canManage ? ' · ຈັດການໄດ້' : ' · ເບິ່ງໄດ້') : ''}</option>`
            ).join('');
            if (activeTournamentId !== null) select.value = String(activeTournamentId);
        }
        async function loadTournamentList() {
            const result = await apiRequest('tournaments');
            tournaments = result.tournaments || [];
            if (!tournaments.length) throw new Error('No tournaments are available.');
            const firstManagedTournament = isManager ? tournaments.find(tournament => tournament.canManage) : null;
            const selectedTournament = firstManagedTournament || tournaments[0];
            activeTournamentId = selectedTournament.id;
            activeTournamentName = selectedTournament.name;
            renderTournamentOptions();
        }
        async function selectTournament(value) {
            const tournamentId = Number(value);
            if (!tournaments.some(tournament => tournament.id === tournamentId) ||
                tournamentId === activeTournamentId) return;
            try {
                await loadDatabaseState(false, tournamentId);
            } catch (error) {
                renderTournamentOptions();
                showServerNotice(`Could not load this tournament: ${error.message}`);
                console.error(error);
            }
        }
        function openTournamentDialog() {
            if (!requireAdmin()) return;
            document.getElementById('tournamentOverlay').hidden = false;
            document.getElementById('tournamentName').focus();
        }
        function closeTournamentDialog() {
            document.getElementById('tournamentOverlay').hidden = true;
            document.getElementById('tournamentForm').reset();
        }
        async function createTournament(event) {
            event.preventDefault();
            if (!requireAdmin()) return;
            const form = document.getElementById('tournamentForm');
            const submit = form.querySelector('[type="submit"]');
            submit.disabled = true;
            try {
                const result = await apiRequest('tournaments', {
                    method: 'POST',
                    headers: { 'X-CSRF-Token': csrfToken },
                    body: JSON.stringify({ name: document.getElementById('tournamentName').value.trim() })
                });
                tournaments.push(result.tournament);
                await loadDatabaseState(false, result.tournament.id);
                renderTournamentOptions();
                closeTournamentDialog();
            } catch (error) {
                renderTournamentOptions();
                showServerNotice(`Could not create tournament: ${error.message}`);
                console.error(error);
            } finally {
                submit.disabled = false;
            }
        }
        document.getElementById('tournamentForm').addEventListener('submit', createTournament);

        function renderManagerTournamentOptions(selectedIds = []) {
            const select = document.getElementById('managerTournamentSelect');
            select.innerHTML = tournaments.map(tournament =>
                `<option value="${tournament.id}">${esc(tournament.name)}</option>`
            ).join('');
            Array.from(select.options).forEach(option => {
                option.selected = selectedIds.includes(Number(option.value));
            });
        }
        function renderManagerList() {
            const container = document.getElementById('managerList');
            if (!tournamentManagers.length) {
                container.innerHTML = '<p class="small muted">ຍັງບໍ່ມີຜູ້ດູແລ Tournament.</p>';
                return;
            }
            container.innerHTML = tournamentManagers.map(manager => {
                const names = manager.tournamentIds.map(id =>
                    tournaments.find(tournament => tournament.id === id)?.name
                ).filter(Boolean);
                return `<div class="manager-row"><div><b>${esc(manager.username)}</b><div class="small muted">${esc(names.join(', '))}</div></div><button type="button" onclick="editManagerAssignments(${manager.id})">ປ່ຽນລາຍການ</button></div>`;
            }).join('');
        }
        async function loadManagerList() {
            const result = await apiRequest('managers');
            tournamentManagers = result.managers || [];
            renderManagerList();
        }
        async function openManagerDialog() {
            if (!requireAdmin()) return;
            resetManagerForm();
            renderManagerTournamentOptions();
            document.getElementById('managerOverlay').hidden = false;
            try {
                await loadManagerList();
            } catch (error) {
                showServerNotice(`Could not load tournament managers: ${error.message}`);
                alert(error.message);
                console.error(error);
            }
        }
        function resetManagerForm() {
            editingManagerId = null;
            document.getElementById('managerForm').reset();
            document.getElementById('managerCredentials').hidden = false;
            document.getElementById('managerUsername').required = true;
            document.getElementById('managerPassword').required = true;
            document.getElementById('managerPasswordConfirm').required = true;
            document.getElementById('managerDialogTitle').textContent = 'ຈັດການຜູ້ດູແລ Tournament';
            document.getElementById('managerFormHelp').textContent =
                'ຜູ້ດູແລຈັດການໄດ້ສະເພາະ Tournament ທີ່ເລືອກ.';
            document.getElementById('managerSubmitButton').textContent = 'ສ້າງຜູ້ດູແລ';
            document.getElementById('cancelManagerEdit').hidden = true;
            renderManagerTournamentOptions();
        }
        function closeManagerDialog() {
            document.getElementById('managerOverlay').hidden = true;
            resetManagerForm();
        }
        function editManagerAssignments(managerId) {
            const manager = tournamentManagers.find(item => item.id === managerId);
            if (!manager || !requireAdmin()) return;
            editingManagerId = manager.id;
            document.getElementById('managerCredentials').hidden = true;
            document.getElementById('managerUsername').required = false;
            document.getElementById('managerPassword').required = false;
            document.getElementById('managerPasswordConfirm').required = false;
            document.getElementById('managerDialogTitle').textContent = `ປ່ຽນ Tournament ຂອງ ${manager.username}`;
            document.getElementById('managerFormHelp').textContent =
                'ເລືອກລາຍການໃໝ່; ຜູ້ດູແລນີ້ຈະເຫັນສິດແກ້ໄຂຕາມລາຍການທີ່ເລືອກ.';
            document.getElementById('managerSubmitButton').textContent = 'ບັນທຶກການມອບໝາຍ';
            document.getElementById('cancelManagerEdit').hidden = false;
            renderManagerTournamentOptions(manager.tournamentIds);
        }
        async function saveManager(event) {
            event.preventDefault();
            if (!requireAdmin()) return;
            const tournamentIds = Array.from(
                document.getElementById('managerTournamentSelect').selectedOptions,
                option => Number(option.value)
            );
            if (!tournamentIds.length) {
                alert('ກະລຸນາເລືອກ Tournament ຢ່າງໜ້ອຍ 1 ລາຍການ');
                return;
            }
            const submit = document.getElementById('managerSubmitButton');
            submit.disabled = true;
            try {
                const body = editingManagerId === null
                    ? {
                        username: document.getElementById('managerUsername').value.trim(),
                        password: document.getElementById('managerPassword').value,
                        confirmPassword: document.getElementById('managerPasswordConfirm').value,
                        tournamentIds
                    }
                    : { managerId: editingManagerId, tournamentIds };
                const result = await apiRequest('managers', {
                    method: 'POST',
                    headers: { 'X-CSRF-Token': csrfToken },
                    body: JSON.stringify(body)
                });
                await loadManagerList();
                resetManagerForm();
                if (result.manager) {
                    alert('ສ້າງຜູ້ດູແລແລ້ວ. ແຈ້ງຊື່ແລະລະຫັດຜ່ານໃຫ້ຜູ້ດູແລຢ່າງປອດໄພ.');
                } else {
                    alert('ອັບເດດການມອບໝາຍແລ້ວ');
                }
            } catch (error) {
                showServerNotice(`Could not save tournament manager: ${error.message}`);
                alert(error.message);
                console.error(error);
            } finally {
                submit.disabled = false;
            }
        }
        document.getElementById('managerForm').addEventListener('submit', saveManager);

        async function migrateLegacyDataIfAvailable() {
            let raw;
            try {
                raw = localStorage.getItem('badminton-manager-10');
            } catch (error) {
                showServerNotice(`Could not read the previous browser data: ${error.message}`);
                console.error(error);
                return false;
            }
            if (!raw) return true;
            let previousData;
            try {
                previousData = normalizeData(JSON.parse(raw));
            } catch (error) {
                showServerNotice(`Previous browser data could not be imported: ${error.message}`);
                console.error(error);
                return false;
            }
            if (!confirm('A tournament is saved in this browser but not in the database. Import it now?')) return true;
            data = previousData;
            updateConfigInputs();
            render();
            return await save();
        }
        let tournamentLoadSequence = 0;
        async function loadDatabaseState(offerMigration = false, tournamentId = activeTournamentId) {
            const sequence = ++tournamentLoadSequence;
            const result = await apiRequest('state', {}, { tournamentId });
            if (sequence !== tournamentLoadSequence) return;
            activeTournamentId = Number(tournamentId);
            const tournament = tournaments.find(item => item.id === activeTournamentId);
            activeTournamentName = tournament ? tournament.name : '';
            databaseConfigured = result.configured;
            canManageCurrent = isAdmin || Boolean(result.canManage);
            data = normalizeData(result.state);
            let migrationSucceeded = true;
            if (offerMigration && !databaseConfigured && isAdmin) {
                migrationSucceeded = await migrateLegacyDataIfAvailable();
            }
            updateConfigInputs();
            renderTournamentOptions();
            setAppPanelsVisible(true);
            render();
            if (migrationSucceeded) hideServerNotice();
        }
        async function initialize() {
            setAppPanelsVisible(false);
            updateAuthUi();
            try {
                const auth = await apiRequest('auth');
                csrfToken = auth.csrfToken;
                isAdmin = auth.isAdmin;
                isManager = auth.role === 'manager';
                adminSetupRequired = auth.needsSetup;
                serverReady = true;
                updateAuthUi();
                await loadTournamentList();
                await loadDatabaseState(true, activeTournamentId);
                if (adminSetupRequired && !isAdmin) openAuth();
            } catch (error) {
                serverReady = false;
                isAdmin = false;
                isManager = false;
                canManageCurrent = false;
                updateAuthUi();
                showServerNotice(window.location.protocol === 'file:'
                    ? 'Open the hosted HTTPS website to connect to PHP and MySQL; this local file cannot reach the database.'
                    : `Database connection failed: ${error.message}`);
                console.error(error);
            }
        }

        function updateGroupOptions() {
            const count = Number(document.getElementById('teamCountInput').value);
            const select = document.getElementById('groupCountInput');
            const previous = Number(select.value) || data.teams.length;
            const options = Number.isInteger(count) && count >= 4 && count <= 32 ? groupCountsFor(count) : [];
            select.innerHTML = options.map(option => `<option value="${option}">${option} ກຸ່ມ · ${count / option} ທີມຕໍ່ກຸ່ມ</option>`).join('');
            if (!options.length) {
                select.innerHTML = '<option value="">ຈຳນວນທີມບໍ່ຖືກຕ້ອງ</option>';
                return;
            }
            select.value = String(options.includes(previous) ? previous : options[0]);
        }
        function updateConfigInputs() {
            document.getElementById('teamCountInput').value = totalTeamCount();
            updateGroupOptions();
            document.getElementById('groupCountInput').value = String(data.teams.length);
            document.getElementById('courtCountInput').value = data.courtCount;
        }
        function applyTournamentConfig() {
            if (!requireEditor()) return;
            const teamCount = Number(document.getElementById('teamCountInput').value);
            const groupCount = Number(document.getElementById('groupCountInput').value);
            if (!Number.isInteger(teamCount) || teamCount < 4 || teamCount > 32 || !groupCountsFor(teamCount).includes(groupCount)) {
                alert('ກະລຸນາເລືອກຈຳນວນທີມ 4–32 ແລະ ຈຳນວນກຸ່ມທີ່ແບ່ງລົງຕົວ');
                return;
            }
            if (teamCount === totalTeamCount() && groupCount === data.teams.length) return;
            if (!confirm('ປ່ຽນຮູບແບບການແຂ່ງຂັນບໍ? ຄະແນນເກົ່າຈະຖືກລ້າງ ແຕ່ຊື່ທີມເດີມຈະຖືກຮັກສາເທົ່າທີ່ຍັງມີ.')) return;
            const teamNames = data.teams.flat();
            const teamPerGroup = teamCount / groupCount;
            data = {
                courtCount: data.courtCount,
                teams: Array.from({ length: groupCount }, (_, groupIndex) =>
                    Array.from({ length: teamPerGroup }, (_, teamIndex) => {
                        const absoluteIndex = groupIndex * teamPerGroup + teamIndex;
                        return teamNames[absoluteIndex] || `ທີມ ${groupLabel(groupIndex)}${teamIndex + 1}`;
                    })),
                results: {},
                ko: {}
            };
            save();
            updateConfigInputs();
            render();
        }
        async function applyCourtCount() {
            if (!requireEditor()) return;
            const courtCount = Number(document.getElementById('courtCountInput').value);
            if (!Number.isInteger(courtCount) || courtCount < 1 || courtCount > 20) {
                alert('ກະລຸນາໃສ່ຈຳນວນສະໜາມຕັ້ງແຕ່ 1 ຫາ 20');
                document.getElementById('courtCountInput').value = data.courtCount;
                return;
            }
            if (courtCount === data.courtCount) return;
            const previousCount = data.courtCount;
            data.courtCount = courtCount;
            render();
            if (!await save()) {
                data.courtCount = previousCount;
                updateConfigInputs();
                render();
                return;
            }
            alert(`ຕັ້ງຈຳນວນສະໜາມເປັນ ${courtCount} ສະໜາມແລ້ວ`);
        }
        function names() {
            document.getElementById('teamGroups').innerHTML = data.teams.map((group, groupIndex) =>
                `<div><div class="grouphead"><h3>ກຸ່ມ ${groupLabel(groupIndex)}</h3><span class="badge">${group.length} ທີມ</span></div>${group.map((name, teamIndex) =>
                    `<div class="teamrow"><span>${groupLabel(groupIndex)}${teamIndex + 1}</span><input id="team-${groupIndex}-${teamIndex}" value="${esc(name)}" ${canManageCurrent ? '' : 'disabled'}></div>`
                ).join('')}</div>`
            ).join('');
        }
        async function saveTeams() {
            if (!requireEditor()) return;
            data.teams = data.teams.map((group, groupIndex) =>
                group.map((name, teamIndex) => document.getElementById(`team-${groupIndex}-${teamIndex}`).value.trim() || name)
            );
            render();
            if (await save()) alert('ບັນທຶກຊື່ທີມແລ້ວ');
        }
        function setScore(key, side, value) {
            if (!requireEditor()) return;
            data.results[key] = data.results[key] || {};
            data.results[key][side] = value === '' ? null : Number(value);
            save();
            render(false);
        }
        function scheduledMatches() {
            const byGroup = data.teams.map((group, groupIndex) =>
                matchesForGroup(group.length).map(([a, b], matchIndex) => ({
                    groupIndex,
                    a,
                    b,
                    key: groupMatchKey(groupIndex, matchIndex),
                    teamAKey: `${groupIndex}-${a}`,
                    teamBKey: `${groupIndex}-${b}`
                }))
            );
            const matches = [];
            for (let index = 0; index < byGroup[0].length; index++) {
                byGroup.forEach(groupMatches => { if (groupMatches[index]) matches.push(groupMatches[index]) });
            }
            const rounds = [];
            let remainingMatches = matches;
            while (remainingMatches.length) {
                const round = [];
                const teamsPlaying = new Set();
                const waitingMatches = [];
                remainingMatches.forEach(match => {
                    if (round.length < data.courtCount &&
                        !teamsPlaying.has(match.teamAKey) &&
                        !teamsPlaying.has(match.teamBKey)) {
                        round.push(match);
                        teamsPlaying.add(match.teamAKey);
                        teamsPlaying.add(match.teamBKey);
                    } else {
                        waitingMatches.push(match);
                    }
                });
                rounds.push(round);
                remainingMatches = waitingMatches;
            }
            return rounds;
        }
        function schedule() {
            document.getElementById('scheduleList').innerHTML = scheduledMatches().map((matches, roundIndex) =>
                `<div style="margin-top:17px"><h3>ຮອບທີ ${roundIndex + 1}</h3>${matches.map((match, courtIndex) => {
                    const value = data.results[match.key] || {};
                    const group = data.teams[match.groupIndex];
                    return `<div class="match"><b>ສະໜາມ ${courtIndex + 1}<br><span class="small">${groupLabel(match.groupIndex)}</span></b><span>${groupLabel(match.groupIndex)}${match.a + 1} · ${esc(group[match.a])}</span><input type="number" min="0" placeholder="ຄະແນນ" value="${value.a ?? ''}" ${canManageCurrent ? '' : 'disabled'} onchange="setScore('${match.key}','a',this.value)"><span class="vs">VS</span><input type="number" min="0" placeholder="ຄະແນນ" value="${value.b ?? ''}" ${canManageCurrent ? '' : 'disabled'} onchange="setScore('${match.key}','b',this.value)"><span>${groupLabel(match.groupIndex)}${match.b + 1} · ${esc(group[match.b])}</span></div>`;
                }).join('')}</div>`
            ).join('');
        }
        function rank(groupIndex) {
            const ranked = data.teams[groupIndex].map(name => ({ name, wins: 0, played: 0, pointsFor: 0, pointsAgainst: 0 }));
            matchesForGroup(ranked.length).forEach(([first, second], matchIndex) => {
                const result = data.results[groupMatchKey(groupIndex, matchIndex)];
                if (!result || result.a == null || result.b == null || result.a === result.b) return;
                const teamA = ranked[first], teamB = ranked[second];
                teamA.played++;
                teamB.played++;
                teamA.pointsFor += result.a;
                teamA.pointsAgainst += result.b;
                teamB.pointsFor += result.b;
                teamB.pointsAgainst += result.a;
                if (result.a > result.b) teamA.wins++;
                else teamB.wins++;
            });
            return ranked.sort((a, b) => b.wins - a.wins ||
                (b.pointsFor - b.pointsAgainst) - (a.pointsFor - a.pointsAgainst) ||
                b.pointsFor - a.pointsFor);
        }
        function table(groupIndex) {
            return `<div class="card"><h2>ກຸ່ມ ${groupLabel(groupIndex)}</h2><table><thead><tr><th>ອັນດັບ</th><th>ທີມ</th><th>ແຂ່ງ</th><th>ຊະນະ</th><th>ໄດ້-ເສຍ</th><th>ຜົນຕ່າງ</th></tr></thead><tbody>${rank(groupIndex).map((team, index) =>
                `<tr><td>${index + 1}</td><td>${esc(team.name)}</td><td>${team.played}</td><td>${team.wins}</td><td>${team.pointsFor}-${team.pointsAgainst}</td><td>${team.pointsFor - team.pointsAgainst}</td></tr>`
            ).join('')}</tbody></table></div>`;
        }
        function matchOutcome(key, teamA, teamB) {
            const score = data.ko[key];
            if (!score || score.a == null || score.b == null || score.a === score.b) return null;
            return score.a > score.b ? { winner: teamA, loser: teamB } : { winner: teamB, loser: teamA };
        }
        function knockoutRounds() {
            let participants = [];
            if (data.teams.length === 1) {
                const group = rank(0);
                participants = [group[0].name, group[1].name];
            } else {
                for (let groupIndex = 0; groupIndex < data.teams.length; groupIndex += 2) {
                    const firstGroup = rank(groupIndex);
                    const secondGroup = rank(groupIndex + 1);
                    participants.push(firstGroup[0].name, secondGroup[1].name, secondGroup[0].name, firstGroup[1].name);
                }
            }
            const rounds = [];
            while (participants.length >= 2) {
                const current = [];
                for (let index = 0; index < participants.length; index += 2) {
                    const matchIndex = index / 2;
                    const key = `k${rounds.length}m${matchIndex}`;
                    current.push({ key, teamA: participants[index], teamB: participants[index + 1] });
                }
                rounds.push(current);
                participants = current.map(match => {
                    const outcome = matchOutcome(match.key, match.teamA, match.teamB);
                    return outcome ? outcome.winner : null;
                });
            }
            return rounds;
        }
        function knockoutRoundName(roundIndex, totalRounds) {
            if (roundIndex === totalRounds - 1) return 'ຮອບຊິງຊະນະເລີດ';
            if (roundIndex === totalRounds - 2) return 'ຮອບຮອງຊະນະເລີດ';
            return `ຮອບ ${2 ** (totalRounds - roundIndex)} ທີມ`;
        }
        function koRow(match, label) {
            if (!match.teamA || !match.teamB) return `<div class="notice">${label}: ລໍຖ້າຜົນຈາກຮອບກ່ອນໜ້າ</div>`;
            const score = data.ko[match.key] || {};
            return `<div class="match" style="grid-template-columns:1fr 65px 30px 65px 1fr"><b>${esc(match.teamA)}</b><input type="number" min="0" max="2" placeholder="ເກມ" value="${score.a ?? ''}" ${canManageCurrent ? '' : 'disabled'} onchange="setKO('${match.key}','a',this.value)"><span class="vs">VS</span><input type="number" min="0" max="2" placeholder="ເກມ" value="${score.b ?? ''}" ${canManageCurrent ? '' : 'disabled'} onchange="setKO('${match.key}','b',this.value)"><b class="right">${esc(match.teamB)}</b></div>`;
        }
        function setKO(key, side, value) {
            if (!requireEditor()) return;
            data.ko[key] = data.ko[key] || {};
            data.ko[key][side] = value === '' ? null : Number(value);
            save();
            renderKO();
            updateAuthUi();
        }
        function renderKO() {
            const rounds = knockoutRounds();
            document.getElementById('knockoutRounds').innerHTML = rounds.map((matches, roundIndex) =>
                `<div class="card"><h2>${knockoutRoundName(roundIndex, rounds.length)}</h2>${matches.map((match, matchIndex) =>
                    koRow(match, `ຄູ່ ${matchIndex + 1}`)
                ).join('')}</div>`
            ).join('');
            const thirdCard = document.getElementById('thirdCard');
            const third = document.getElementById('third');
            if (rounds.length < 2) {
                thirdCard.hidden = true;
                third.innerHTML = '';
                return;
            }
            const semifinals = rounds[rounds.length - 2];
            const firstOutcome = matchOutcome(semifinals[0].key, semifinals[0].teamA, semifinals[0].teamB);
            const secondOutcome = matchOutcome(semifinals[1].key, semifinals[1].teamA, semifinals[1].teamB);
            thirdCard.hidden = false;
            third.innerHTML = koRow({ key: 'third', teamA: firstOutcome?.loser, teamB: secondOutcome?.loser }, 'ຊິງອັນດັບ 3');
        }
        function updateSummary() {
            const teamCount = totalTeamCount();
            const groupCount = data.teams.length;
            const teamsPerGroup = data.teams[0].length;
            const groupMatchCount = data.teams.reduce((total, group) => total + matchesForGroup(group.length).length, 0);
            const knockoutMatchCount = groupCount * 2 - 1;
            document.getElementById('subtitle').textContent = `${activeTournamentName} · ${teamCount} ທີມ · ${groupCount} ກຸ່ມ · ${data.courtCount} ສະໜາມ`;
            document.getElementById('teamCountStat').textContent = teamCount;
            document.getElementById('groupCountStat').textContent = `${groupCount} ກຸ່ມ, ກຸ່ມລະ ${teamsPerGroup} ທີມ`;
            document.getElementById('courtCountStat').textContent = data.courtCount;
            document.getElementById('groupMatchesStat').textContent = groupMatchCount;
            document.getElementById('knockoutMatchesStat').textContent = knockoutMatchCount;
            document.getElementById('scheduleIntro').textContent =
                `ມີ ${data.courtCount} ສະໜາມ; ຕາຕະລາງຈະຈັດແຂ່ງໃຫ້ແຕ່ລະທີມລົງສະໜາມໄດ້ພຽງ 1 ຄັ້ງຕໍ່ຮອບ. ກອກຄະແນນເພື່ອບັນທຶກຜົນ`;
            document.getElementById('rulesSummary').textContent = `ແຂ່ງພົບກັນໝົດໃນກຸ່ມ: ${groupCount} ກຸ່ມ, ກຸ່ມລະ ${teamsPerGroup} ທີມ. ຊະນະ 1 ຄະແນນ, ແພ້ 0 ຄະແນນ.`;
            document.getElementById('groupFormatRule').textContent = `ທັງ ${groupCount} ກຸ່ມ ມີກຸ່ມລະ ${teamsPerGroup} ທີມ`;
            document.getElementById('qualifierRule').textContent = `ອັນດັບ 1–2 ຂອງແຕ່ລະກຸ່ມເຂົ້າຮອບ knockout (${groupCount * 2} ທີມ)`;
        }
        function render(doNames = true) {
            if (doNames) names();
            schedule();
            document.getElementById('standingsTables').innerHTML = data.teams.map((_, groupIndex) => table(groupIndex)).join('');
            renderKO();
            updateSummary();
            const matches = data.teams.flatMap((group, groupIndex) =>
                matchesForGroup(group.length).map((_, matchIndex) => data.results[groupMatchKey(groupIndex, matchIndex)])
            );
            const completed = matches.filter(result => result && result.a != null && result.b != null).length;
            document.getElementById('progress').textContent = `ບັນທຶກຜົນແລ້ວ ${completed} ຈາກ ${matches.length} ເກມ`;
            document.getElementById('bar').style.width = (completed / matches.length * 100) + '%';
            updateAuthUi();
        }
        function resetAll() {
            if (!requireEditor()) return;
            if (!confirm('ລ້າງຜົນທັງໝົດແລະຄືນຊື່ທີມເປັນຄ່າເລີ່ມຕົ້ນ?')) return;
            data.teams = data.teams.map((group, groupIndex) =>
                group.map((_, teamIndex) => `ທີມ ${groupLabel(groupIndex)}${teamIndex + 1}`)
            );
            data.results = {};
            data.ko = {};
            save();
            render();
        }
        function backup() {
            if (!requireEditor()) return;
            const anchor = document.createElement('a');
            const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
            anchor.href = url;
            anchor.download = 'badminton-tournament-backup.json';
            anchor.click();
            URL.revokeObjectURL(url);
        }
        function restore(event) {
            if (!requireEditor()) return;
            const file = event.target.files[0];
            if (!file) return;
            const reader = new FileReader();
            reader.onload = async () => {
                try {
                    data = normalizeData(JSON.parse(reader.result));
                    updateConfigInputs();
                    render();
                    if (await save()) alert('ນຳເຂົ້າຂໍ້ມູນສຳເລັດ');
                } catch (error) {
                    alert('ໄຟລ໌ບໍ່ຖືກຕ້ອງ');
                    console.error(error);
                }
            };
            reader.readAsText(file);
        }
        initialize();
