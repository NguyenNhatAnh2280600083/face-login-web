const video = document.getElementById('video');
const canvas = document.getElementById('overlay');
const usernameInput = document.getElementById('username');
const btnToggleCam = document.getElementById('btn-toggle-cam');
const btnEnroll = document.getElementById('btn-enroll');
const btnLogin = document.getElementById('btn-login');
const btnManageUsers = document.getElementById('btn-manage-users');
const statusMsg = document.getElementById('status-message');
const loadingOverlay = document.getElementById('loading-overlay');
const scanLabel = document.getElementById('scan-label');
const enrollProgress = document.getElementById('enroll-progress');
const enrollCountSpan = document.getElementById('enroll-count');
const progressFill = document.getElementById('progress-fill');

// Modal Elements
const userModal = document.getElementById('user-modal');
const userList = document.getElementById('user-list');
const closeModal = document.querySelector('.close-modal');

// Theme Elements
const themeToggle = document.querySelector('#checkbox');
const themeLabel = document.querySelector('#theme-label');

let isCameraOn = false;
let stream = null;
let detectionInterval = null;
let db = null;

// Biến cho bảo mật và liveness
let failedAttempts = 0;
let isLocked = false;
let lockTimeout = null;
let lastActivityTime = Date.now();
let autoOffInterval = null;

// --- TOAST NOTIFICATION ---
function showToast(message, type = 'info') {
    const container = document.getElementById('toast-container');
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    toast.innerText = message;
    container.appendChild(toast);
    
    setTimeout(() => {
        toast.style.opacity = '0';
        setTimeout(() => toast.remove(), 300);
    }, 3000);
}

// --- THEME LOGIC ---
function initTheme() {
    const currentTheme = localStorage.getItem('theme') || 'light';
    document.documentElement.setAttribute('data-theme', currentTheme);
    if (currentTheme === 'dark') {
        themeToggle.checked = true;
        themeLabel.innerText = "Chế độ sáng";
    }
}

themeToggle.addEventListener('change', (e) => {
    if (e.target.checked) {
        document.documentElement.setAttribute('data-theme', 'dark');
        localStorage.setItem('theme', 'dark');
        themeLabel.innerText = "Chế độ sáng";
    } else {
        document.documentElement.setAttribute('data-theme', 'light');
        localStorage.setItem('theme', 'light');
        themeLabel.innerText = "Chế độ tối";
    }
});

// --- INDEXED DB LOGIC ---
const initDB = () => {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open('FaceAuthDB', 1);
        request.onupgradeneeded = (e) => {
            const db = e.target.result;
            if (!db.objectStoreNames.contains('users')) {
                db.createObjectStore('users', { keyPath: 'username' });
            }
        };
        request.onsuccess = (e) => {
            db = e.target.result;
            resolve(db);
        };
        request.onerror = (e) => reject('Lỗi IndexedDB: ' + e.target.errorCode);
    });
};

const saveUser = async (username, descriptors) => {
    const tx = db.transaction('users', 'readwrite');
    const store = tx.objectStore('users');
    const serializableDescriptors = descriptors.map(d => Array.from(d));
    const userData = { 
        username, 
        descriptors: serializableDescriptors,
        createdAt: new Date().toLocaleString('vi-VN')
    };
    await store.put(userData);
    return new Promise((res) => tx.oncomplete = res);
};

const getAllUsers = async () => {
    const tx = db.transaction('users', 'readonly');
    const store = tx.objectStore('users');
    const request = store.getAll();
    return new Promise((res) => request.onsuccess = () => res(request.result));
};

const deleteUser = async (username) => {
    const tx = db.transaction('users', 'readwrite');
    const store = tx.objectStore('users');
    await store.delete(username);
    return new Promise((res) => tx.oncomplete = res);
};

// --- FACE API & CAMERA ---
async function loadModels() {
    try {
        const MODEL_URL = 'https://cdn.jsdelivr.net/gh/justadudewhohacks/face-api.js@master/weights';
        await Promise.all([
            faceapi.nets.ssdMobilenetv1.loadFromUri(MODEL_URL),
            faceapi.nets.faceLandmark68Net.loadFromUri(MODEL_URL),
            faceapi.nets.faceRecognitionNet.loadFromUri(MODEL_URL)
        ]);
        await initDB();
        loadingOverlay.classList.add('hidden');
        showToast("Hệ thống AI đã sẵn sàng", "success");
        startInactivityCheck();
    } catch (error) {
        console.error(error);
        document.getElementById('loading-text').innerText = "Lỗi khi tải model AI. Vui lòng kiểm tra kết nối mạng.";
    }
}

function handleFailedAttempt() {
    failedAttempts++;
    if (failedAttempts >= 5) {
        isLocked = true;
        showToast("Hệ thống bị khóa 1 phút do thử sai nhiều lần!", "error");
        lockTimeout = setTimeout(() => {
            isLocked = false; failedAttempts = 0;
            showToast("Đã mở khóa hệ thống", "info");
        }, 60000);
    }
}

function startInactivityCheck() {
    autoOffInterval = setInterval(() => {
        if (isCameraOn && (Date.now() - lastActivityTime > 30000)) {
            showToast("Camera tự tắt để tiết kiệm pin", "info");
            stopCamera();
        }
    }, 5000);
}

async function toggleCamera() {
    if (isLocked) return;
    lastActivityTime = Date.now();
    isCameraOn ? stopCamera() : await startCamera();
}

async function startCamera() {
    try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 480 } });
        video.srcObject = stream;
        isCameraOn = true;
        btnToggleCam.innerText = "Tắt Camera";
        btnToggleCam.classList.replace('secondary', 'danger');
        scanLabel.innerText = "Đang quét...";
        await video.play();
        const displaySize = { width: video.videoWidth, height: video.videoHeight };
        faceapi.matchDimensions(canvas, displaySize);
        startDetectionLoop(displaySize);
    } catch (err) {
        showToast("Lỗi truy cập Camera", "error");
    }
}

function stopCamera() {
    if (stream) {
        stream.getTracks().forEach(track => track.stop());
        video.srcObject = null;
        isCameraOn = false;
        btnToggleCam.innerText = "Bật Camera";
        btnToggleCam.classList.replace('danger', 'secondary');
        scanLabel.innerText = "Chưa bật camera";
        clearInterval(detectionInterval);
        canvas.getContext('2d').clearRect(0, 0, canvas.width, canvas.height);
    }
}

function startDetectionLoop(displaySize) {
    detectionInterval = setInterval(async () => {
        if (!isCameraOn) return;
        const detections = await faceapi.detectAllFaces(video).withFaceLandmarks().withFaceDescriptors();
        const resizedDetections = faceapi.resizeResults(detections, displaySize);
        const context = canvas.getContext('2d');
        context.clearRect(0, 0, canvas.width, canvas.height);
        faceapi.draw.drawDetections(canvas, resizedDetections);
        faceapi.draw.drawFaceLandmarks(canvas, resizedDetections);
    }, 100);
}

// --- CORE ACTIONS ---
async function enrollFace() {
    if (isLocked) return;
    lastActivityTime = Date.now();
    const username = usernameInput.value.trim();
    if (!username) return showToast("Vui lòng nhập tên người dùng", "error");
    if (!isCameraOn) return showToast("Vui lòng bật camera", "error");

    const users = await getAllUsers();
    if (users.find(u => u.username === username)) return showToast("Tên người dùng đã tồn tại", "error");

    btnEnroll.disabled = true;
    enrollProgress.classList.remove('hidden');
    const descriptors = [];
    for (let i = 1; i <= 3; i++) {
        showStatus(`Đang chụp lần ${i}/3...`, "blue");
        await new Promise(r => setTimeout(r, 1000));
        const d = await faceapi.detectSingleFace(video).withFaceLandmarks().withFaceDescriptor();
        if (d) {
            descriptors.push(d.descriptor);
            enrollCountSpan.innerText = i;
            progressFill.style.width = `${(i / 3) * 100}%`;
        } else { i--; showToast("Không thấy mặt, hãy nhìn thẳng", "info"); }
    }

    await saveUser(username, descriptors);
    showToast(`Đăng ký thành công: ${username}`, "success");
    setTimeout(() => {
        enrollProgress.classList.add('hidden');
        usernameInput.value = "";
        btnEnroll.disabled = false;
    }, 2000);
}

async function loginFace() {
    if (isLocked) return;
    lastActivityTime = Date.now();
    if (!isCameraOn) return showToast("Hãy bật camera trước", "error");
    
    const users = await getAllUsers();
    if (users.length === 0) return showToast("Chưa có dữ liệu người dùng", "error");

    showStatus("Đang nhận diện...", "blue");
    const d = await faceapi.detectSingleFace(video).withFaceLandmarks().withFaceDescriptor();
    if (!d) return showToast("Không phát hiện khuôn mặt", "error");

    const labeled = users.map(u => new faceapi.LabeledFaceDescriptors(u.username, u.descriptors.map(desc => new Float32Array(desc))));
    const matcher = new faceapi.FaceMatcher(labeled, 0.6);
    const match = matcher.findBestMatch(d.descriptor);

    if (match.label !== 'unknown') {
        showToast(`Xin chào ${match.label}!`, "success");
        localStorage.setItem('logged_in_user', match.label);
        setTimeout(() => window.location.href = 'dashboard.html', 1000);
    } else {
        showToast("Không nhận diện được khuôn mặt", "error");
        handleFailedAttempt();
    }
}

// --- USER MANAGEMENT ---
btnManageUsers.addEventListener('click', async () => {
    const users = await getAllUsers();
    userList.innerHTML = '';
    users.forEach(u => {
        const li = document.createElement('li');
        li.className = 'user-item';
        li.innerHTML = `
            <div class="user-info">
                <strong>${u.username}</strong>
                <span class="user-date">Đăng ký: ${u.createdAt || 'N/A'}</span>
            </div>
            <button class="delete-btn" onclick="confirmDelete('${u.username}')">Xóa</button>
        `;
        userList.appendChild(li);
    });
    userModal.classList.remove('hidden');
});

// Export/Import Logic
document.getElementById('btn-export-db').addEventListener('click', async () => {
    const users = await getAllUsers();
    const dataStr = JSON.stringify(users, null, 2);
    const blob = new Blob([dataStr], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `face_auth_db_${new Date().getTime()}.json`;
    a.click();
    showToast("Đã xuất dữ liệu thành công", "success");
});

document.getElementById('btn-import-db').addEventListener('click', () => {
    document.getElementById('import-input').click();
});

document.getElementById('import-input').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = async (event) => {
        try {
            const users = JSON.parse(event.target.result);
            if (!Array.isArray(users)) throw new Error("Định dạng file không hợp lệ");
            
            for (const user of users) {
                await saveUser(user.username, user.descriptors.map(d => new Float32Array(d)));
            }
            showToast(`Đã nhập ${users.length} người dùng`, "success");
            btnManageUsers.click(); // Refresh list
        } catch (err) {
            showToast("Lỗi khi nhập dữ liệu: " + err.message, "error");
        }
    };
    reader.readAsText(file);
});

window.confirmDelete = async (name) => {
    if (confirm(`Xóa người dùng ${name}?`)) {
        await deleteUser(name);
        showToast(`Đã xóa ${name}`, "info");
        btnManageUsers.click(); // Refresh list
    }
};

closeModal.onclick = () => userModal.classList.add('hidden');
window.onclick = (e) => { if (e.target == userModal) userModal.classList.add('hidden'); };

function showStatus(text, color) {
    statusMsg.innerText = text;
    statusMsg.style.color = color === 'red' ? '#c62828' : '#1565c0';
}

// Global Activity Tracker
['mousedown', 'keydown', 'mousemove', 'touchstart'].forEach(evt => {
    window.addEventListener(evt, () => { lastActivityTime = Date.now(); });
});

btnToggleCam.addEventListener('click', toggleCamera);
btnEnroll.addEventListener('click', enrollFace);
btnLogin.addEventListener('click', loginFace);

initTheme();
loadModels();
