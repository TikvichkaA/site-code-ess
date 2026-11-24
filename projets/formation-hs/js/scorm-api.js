/**
 * SCORM 2004 API Wrapper
 * S'intègre avec quiz-engine.js via ProgressTracker.saveQuizScore
 * Doit être chargé EN DERNIER (après tous les autres scripts)
 */
(function () {
    'use strict';

    var _api = null;

    function findAPI(win) {
        var tries = 0;
        while (!win.API_1484_11 && win.parent && win.parent !== win && tries < 7) {
            win = win.parent;
            tries++;
        }
        return win.API_1484_11 || null;
    }

    function getAPI() {
        if (_api) return _api;
        _api = findAPI(window);
        if (!_api && window.opener) _api = findAPI(window.opener);
        return _api;
    }

    function scormInit() {
        var api = getAPI();
        if (!api) return;
        try {
            api.Initialize('');
            api.SetValue('cmi.completion_status', 'incomplete');
            api.SetValue('cmi.success_status', 'unknown');
            api.Commit('');
        } catch (e) { /* LMS indisponible */ }
    }

    function scormComplete(scoreRaw, scoreMax) {
        var api = getAPI();
        if (!api) return;
        try {
            var scaled = scoreMax > 0 ? (scoreRaw / scoreMax) : 0;
            var pct = Math.round(scaled * 100);
            api.SetValue('cmi.score.raw', String(pct));
            api.SetValue('cmi.score.min', '0');
            api.SetValue('cmi.score.max', '100');
            api.SetValue('cmi.score.scaled', scaled.toFixed(4));
            api.SetValue('cmi.completion_status', 'completed');
            api.SetValue('cmi.success_status', pct >= 70 ? 'passed' : 'failed');
            api.Commit('');
        } catch (e) { /* LMS indisponible */ }
    }

    function scormTerminate() {
        var api = getAPI();
        if (!api) return;
        try {
            api.Commit('');
            api.Terminate('');
        } catch (e) { /* LMS indisponible */ }
    }

    // Hook sur ProgressTracker.saveQuizScore
    function hookProgressTracker() {
        if (!window.ProgressTracker) return;
        var orig = window.ProgressTracker.saveQuizScore;
        window.ProgressTracker.saveQuizScore = function (moduleId, score, total) {
            if (orig) orig.call(window.ProgressTracker, moduleId, score, total);
            scormComplete(score, total);
        };
    }

    document.addEventListener('DOMContentLoaded', function () {
        scormInit();
        // ProgressTracker est chargé avant ce script, hook immédiat
        hookProgressTracker();
        // Fallback si order de chargement inattendu
        if (!window.ProgressTracker) {
            var maxTries = 10, tries = 0;
            var interval = setInterval(function () {
                tries++;
                if (window.ProgressTracker) { hookProgressTracker(); clearInterval(interval); }
                else if (tries >= maxTries) clearInterval(interval);
            }, 100);
        }
    });

    window.addEventListener('beforeunload', scormTerminate);

    window.ScormAPI = { complete: scormComplete };
})();
