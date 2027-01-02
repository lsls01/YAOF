'use strict';
'require view';
'require fs';
'require poll';
'require ui';

var STATE_LOG = '/tmp/yaof-update-download/log';
var RELEASE_FILE = '/etc/yaof-release.json';
var IMAGE_PATTERN = /^Verified download: (\/tmp\/r5c-[0-9A-Za-z._-]+-sysupgrade\.img\.gz)$/m;

function findDownloadedImage(log) {
	var match = IMAGE_PATTERN.exec(log || '');
	return match ? match[1] : null;
}

function readReleaseInfo(raw) {
	try {
		return JSON.parse(raw || '');
	} catch (e) {
		return null;
	}
}

return view.extend({
	load: function() {
		return Promise.all([
			L.resolveDefault(fs.read(RELEASE_FILE), ''),
			L.resolveDefault(fs.read(STATE_LOG), ''),
			fs.exec('/usr/bin/yaof-update', [ 'download-status' ])
				.then(function(res) { return (res.stdout || '').trim(); })
				.catch(function() { return 'idle'; })
		]);
	},

	render: function(data) {
		var release = readReleaseInfo(data[0]);
		var log = data[1] || '';
		var downloadState = data[2] || 'idle';
		var currentImage = downloadState === 'done' ? findDownloadedImage(log) : null;
		var busy = downloadState === 'running';
		var pollFn = null;

		var checkOutput = E('pre', { 'style': 'white-space: pre-wrap; word-break: break-all;' });
		var downloadInfo = E('p', {});
		var downloadLog = E('pre', { 'style': 'white-space: pre-wrap; word-break: break-all;' });
		downloadLog.textContent = log;
		var flashPath = E('code', {});
		var flashSection = E('div', { 'style': 'display: none' });

		var btnCheck = E('button', {
			'class': 'cbi-button cbi-button-action',
			'click': handleCheck
		}, '检查更新');
		var btnSquashfs = E('button', {
			'class': 'cbi-button cbi-button-action',
			'click': function() { startDownload('squashfs'); }
		}, '下载 squashfs');
		var btnExt4 = E('button', {
			'class': 'cbi-button cbi-button-action',
			'click': function() { startDownload('ext4'); }
		}, '下载 ext4');
		var downloadButtons = [ btnSquashfs, btnExt4 ];

		function setDownloadButtons(disabled) {
			downloadButtons.forEach(function(btn) { btn.disabled = disabled; });
		}

		function showFlash(image) {
			currentImage = image || null;
			if (currentImage) {
				flashPath.textContent = currentImage;
				flashSection.style.display = '';
			} else {
				flashSection.style.display = 'none';
			}
		}

		function stopPoll() {
			if (pollFn) {
				poll.remove(pollFn);
				pollFn = null;
			}
		}

		function refreshDownload() {
			return Promise.all([
				L.resolveDefault(fs.read(STATE_LOG), ''),
				fs.exec('/usr/bin/yaof-update', [ 'download-status' ])
					.then(function(res) { return (res.stdout || '').trim(); })
					.catch(function() { return 'idle'; })
			]).then(function(res) {
				var text = res[0] || '';
				var state = res[1] || 'idle';
				downloadLog.textContent = text;
				if (state === 'done') {
					stopPoll();
					busy = false;
					setDownloadButtons(false);
					var image = findDownloadedImage(text);
					if (image) {
						downloadInfo.textContent = '下载并校验成功：' + image;
						showFlash(image);
					} else {
						downloadInfo.textContent = '下载完成，但日志中没有找到镜像路径。';
						showFlash(null);
					}
				} else if (state.indexOf('failed') === 0) {
					stopPoll();
					busy = false;
					setDownloadButtons(false);
					downloadInfo.textContent = '下载失败（' + state + '），请查看日志。';
					showFlash(null);
				} else if (state === 'running') {
					downloadInfo.textContent = '正在下载并校验镜像…';
				} else {
					stopPoll();
					busy = false;
					setDownloadButtons(false);
					downloadInfo.textContent = '下载未运行。';
				}
			});
		}

		function startDownload(filesystem) {
			if (busy)
				return;
			busy = true;
			setDownloadButtons(true);
			showFlash(null);
			downloadInfo.textContent = '正在启动下载…';
			downloadLog.textContent = '';
			fs.exec('/usr/bin/yaof-update', [ 'download-bg', filesystem ]).then(function(res) {
				if (res.code !== 0) {
					busy = false;
					setDownloadButtons(false);
					downloadInfo.textContent = '无法启动下载：' +
						((res.stderr || res.stdout || '').trim() || ('exit ' + res.code));
					return;
				}
				stopPoll();
				pollFn = refreshDownload;
				poll.add(pollFn, 2);
				refreshDownload();
			}).catch(function(err) {
				busy = false;
				setDownloadButtons(false);
				downloadInfo.textContent = '无法启动下载：' + err.message;
			});
		}

		function handleCheck(ev) {
			btnCheck.disabled = true;
			checkOutput.textContent = '正在检查更新…';
			return fs.exec('/usr/bin/yaof-update', [ 'check' ]).then(function(res) {
				var text = ((res.stdout || '') + (res.stderr || '')).trim();
				checkOutput.textContent = text || ('退出码 ' + res.code);
			}).catch(function(err) {
				checkOutput.textContent = '检查失败：' + err.message;
			}).finally(function() {
				btnCheck.disabled = false;
			});
		}

		function handleFlash(ev) {
			if (!currentImage)
				return;
			var keep = E('input', { 'type': 'checkbox', 'checked': 'checked' });
			var modal = E('div', [
				E('p', {}, [ '确认将 ', E('code', {}, currentImage), ' 刷写到设备并重启？' ]),
				E('p', { 'class': 'alert-message warning' },
					'刷写期间不要断电。完成后设备会重启，需要等待几分钟并重新连接。'),
				E('p', {}, E('label', {}, [
					keep,
					' 保留当前配置（取消勾选将使用 -n 清空配置，并恢复默认地址 192.168.100.1）'
				])),
				E('div', { 'class': 'right' }, [
					E('button', { 'class': 'btn', 'click': function() { ui.hideModal(); } }, '取消'),
					' ',
					E('button', {
						'class': 'btn cbi-button-negative important',
						'click': function() {
							ui.hideModal();
							ui.showModal('刷写中…', [
								E('p', { 'class': 'spinning' },
									'系统正在刷写，请勿断电。等待设备重启后重新连接。')
							]);
							var args = keep.checked ? [ currentImage ] : [ '-n', currentImage ];
							fs.exec('/sbin/sysupgrade', args).then(function(res) {
								if (res && res.code) {
									ui.hideModal();
									ui.addNotification(null, E('p', '刷写失败（退出码 ' + res.code + '）：' +
										((res.stderr || res.stdout || '').trim())));
								}
							}).catch(function(err) {
								ui.addNotification(null, E('p', '刷写失败：' + err.message));
							});
							ui.awaitReconnect(window.location.host, '192.168.100.1');
						}
					}, '确认刷写')
				])
			]);
			ui.showModal('刷写固件', modal);
		}

		var currentSection = E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, '当前固件'),
			release ? E('div', {}, [
				E('p', {}, [ 'Tag: ', E('code', {}, release.tag || '?') ]),
				E('p', {}, [ 'Fingerprint: ', E('code', {}, (release.fingerprint || '').slice(0, 16)) ]),
				E('p', {}, [ 'Repository: ', E('code', {}, release.repository || '?') ])
			]) : E('p', { 'class': 'alert-message danger' },
				'缺少 /etc/yaof-release.json；该页面只适用于受控的 R5C 固件。')
		]);

		if (currentImage) {
			downloadInfo.textContent = '已有校验通过的镜像：' + currentImage;
			showFlash(currentImage);
		} else if (downloadState.indexOf('failed') === 0) {
			downloadInfo.textContent = '上次下载失败（' + downloadState + '）。';
		}

		if (downloadState === 'running') {
			busy = true;
			setDownloadButtons(true);
			downloadInfo.textContent = '正在下载并校验镜像…';
			pollFn = refreshDownload;
			poll.add(pollFn, 2);
			refreshDownload();
		}

		flashSection.appendChild(E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, '刷写'),
			E('p', {}, [ '镜像：', flashPath ]),
			E('p', { 'class': 'alert-message warning' },
				'刷写会重启设备。确认前请备份设置并确保供电稳定。'),
			E('button', {
				'class': 'btn cbi-button-negative important',
				'click': handleFlash
			}, '刷写并重启')
		]));

		return E('div', {}, [
			E('h2', {}, 'YAOF 更新'),
			E('p', {}, '检查本仓库的成功构建状态，下载并校验 R5C 固件。下载不会自动刷机，刷写必须在此页确认或通过 SSH 显式执行。'),
			currentSection,
			E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, '检查与下载'),
				E('div', {}, [ btnCheck, ' ', btnSquashfs, ' ', btnExt4 ]),
				E('p', { 'class': 'alert-message notice' },
					'发布为自动构建的 prerelease，不代表已通过实机验收。跨发行版或不保留配置升级前请先备份。'),
				E('h4', {}, '检查输出'),
				checkOutput,
				E('h4', {}, '下载状态'),
				downloadInfo,
				downloadLog
			]),
			flashSection,
			E('p', { 'class': 'alert-message notice' },
				'CLI 等价操作：yaof-update check；yaof-update download squashfs|ext4；sysupgrade /tmp/<image>.img.gz。')
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
